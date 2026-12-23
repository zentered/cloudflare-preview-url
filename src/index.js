'use strict'

import { readFileSync } from 'node:fs'
import * as core from '@actions/core'
import getDeploymentUrl from './cloudflare.js'
import checkDeploymentStatus from './cloudflare-statuscheck.js'
import getWorkerPreviewUrl from './cloudflare-workers.js'

async function delay(ms) {
  return await new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Reads wait_timeout_minutes. The default covers a build that runs into
 * Cloudflare's 20 minute build limit after waiting for two others in the queue.
 *
 * @returns {number} Minutes to wait, or 0 for no limit
 */
function getWaitTimeout() {
  const input = core.getInput('wait_timeout_minutes') || '60'
  const minutes = Number(input)
  if (!Number.isFinite(minutes) || minutes < 0) {
    throw new Error(
      `wait_timeout_minutes must be 0 or a positive number, got "${input}".`
    )
  }
  return minutes
}

/**
 * Calls check every interval until it returns a truthy value, and once more at
 * the deadline.
 *
 * @param {Function} check - Async function to poll
 * @param {number} interval - Milliseconds between two calls
 * @param {number} timeoutMinutes - Minutes to wait, or 0 for no limit
 * @returns {Promise<*>} The first truthy result of check
 */
async function poll(check, interval, timeoutMinutes) {
  const deadline =
    timeoutMinutes === 0 ? Infinity : Date.now() + timeoutMinutes * 60 * 1000

  for (;;) {
    const result = await check()
    if (result) {
      return result
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new Error(
        `The deployment was not ready after ${timeoutMinutes} minutes. Check the build in the Cloudflare dashboard, or raise wait_timeout_minutes.`
      )
    }
    await delay(Math.min(interval, remaining))
  }
}

/**
 * Returns true when the event is a pull request from another repository.
 * GITHUB_HEAD_REF has only the branch name, so a fork's branch can have the
 * name of an unrelated branch in this repository.
 *
 * @returns {boolean} Whether the pull request comes from a fork
 */
function isForkPullRequest() {
  if (!process.env.GITHUB_EVENT_PATH) {
    return false
  }
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  // head.repo is null when the fork was deleted.
  return (
    Boolean(event.pull_request) &&
    event.pull_request.head.repo?.full_name !== process.env.GITHUB_REPOSITORY
  )
}

async function runPages(options) {
  const {
    cloudflareToken,
    accountId,
    accountEmail,
    projectId,
    githubRepo,
    githubBranch,
    environment,
    commitHash,
    waitForDeploymentReady,
    waitTimeout
  } = options

  const { id, url, aliases } = await getDeploymentUrl(
    cloudflareToken,
    accountId,
    accountEmail,
    projectId,
    githubRepo,
    githubBranch,
    environment,
    commitHash
  )

  if (waitForDeploymentReady) {
    await poll(
      () =>
        checkDeploymentStatus(
          cloudflareToken,
          accountId,
          accountEmail,
          projectId,
          id
        ),
      2000,
      waitTimeout
    )
  }

  core.setOutput('preview_url', url)
  if (aliases && aliases.length > 0) {
    core.setOutput('branch_url', aliases[0])
  }
}

async function runWorkers(options) {
  const {
    cloudflareToken,
    accountId,
    accountEmail,
    workerName,
    githubBranch,
    commitHash,
    waitForDeploymentReady,
    waitTimeout
  } = options

  const findPreview = () =>
    getWorkerPreviewUrl(
      cloudflareToken,
      accountId,
      accountEmail,
      workerName,
      githubBranch,
      commitHash
    )

  const preview = waitForDeploymentReady
    ? await poll(findPreview, 5000, waitTimeout)
    : await findPreview()

  if (!preview) {
    throw new Error(
      `No Worker Preview found for ${workerName}/${githubBranch}. Set wait_until_ready: true to wait for it.`
    )
  }

  if (!preview.url) {
    throw new Error(
      'The Preview deployment has no URL. Check that Preview URLs are enabled for the Worker.'
    )
  }

  core.setOutput('preview_url', preview.url)
  if (preview.branchUrl) {
    core.setOutput('branch_url', preview.branchUrl)
  }
}

async function run() {
  try {
    // On pull_request events GITHUB_REF is refs/pull/N/merge. The branch name is
    // only in GITHUB_HEAD_REF. On pull_request_target GITHUB_REF is the base
    // branch, so keep it.
    const inputBranch = core.getInput('branch', { required: false })
    const headBranch = process.env.GITHUB_REF?.startsWith('refs/pull/')
      ? process.env.GITHUB_HEAD_REF
      : ''
    const githubRef = inputBranch || headBranch || process.env.GITHUB_REF
    const githubProject = process.env.GITHUB_REPOSITORY
    const inputHash = core.getInput('commit_hash', { required: false })
    const projectId = core.getInput('cloudflare_project_id')
    const workerName = core.getInput('cloudflare_worker_name')

    if (!projectId === !workerName) {
      throw new Error(
        'Set exactly one of cloudflare_project_id (Pages) or cloudflare_worker_name (Workers).'
      )
    }

    if (headBranch && !inputBranch && !inputHash && isForkPullRequest()) {
      throw new Error(
        `This pull request comes from a fork. Its branch "${githubRef}" can have the same name as a branch of ${githubProject}. Set branch or commit_hash to choose the deployment.`
      )
    }

    const options = {
      cloudflareToken: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      accountEmail: process.env.CLOUDFLARE_ACCOUNT_EMAIL,
      projectId,
      workerName,
      githubRepo: githubProject.split('/')[1],
      githubBranch: githubRef.replace('refs/heads/', ''),
      environment: core.getInput('environment', { required: false }),
      commitHash: inputHash === '' || inputHash === null ? null : inputHash,
      waitForDeploymentReady: core.getInput('wait_until_ready') === 'true',
      waitTimeout: getWaitTimeout()
    }

    core.info(
      `Retrieving deployment preview for ${options.githubRepo}/${options.githubBranch} ...`
    )

    if (workerName) {
      await runWorkers(options)
    } else {
      await runPages(options)
    }
  } catch (error) {
    core.setFailed(error.message)
  }
}

run()
