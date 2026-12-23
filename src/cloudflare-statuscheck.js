'use strict'

import * as core from '@actions/core'
import createCloudflareClient from './cloudflare-client.js'

// A stage with one of these statuses does not run again. The other values in the
// Cloudflare API are idle, active and success.
const FAILED_STATUSES = {
  failure: 'failed',
  canceled: 'canceled',
  skipped: 'skipped'
}

export default async function waitForDeployment(
  token,
  accountId,
  accountEmail,
  projectId,
  deploymentId
) {
  core.info(`Checking deployment status for ID: ${deploymentId} ...`)

  const cf = createCloudflareClient(token, accountEmail)

  try {
    const build = await cf.pages.projects.deployments.get(deploymentId, {
      account_id: accountId,
      project_name: projectId
    })

    core.debug('Deployment status response:')
    core.debug(JSON.stringify(build))

    if (!build || !build.latest_stage) {
      core.error('Invalid API response: missing deployment')
      core.setFailed('no build with this ID found.')
      throw new Error('No build id. Abort.')
    }

    core.info(
      `Deployment status (#${build.short_id}) ${build.latest_stage.name}: ${build.latest_stage.status}`
    )

    const { name, status } = build.latest_stage

    if (name === 'deploy' && status === 'success') {
      return true
    }

    // A skipped deployment can keep a stage that never starts, such as
    // queued: idle.
    const finalStatus = build.is_skipped ? 'skipped' : status
    const outcome = FAILED_STATUSES[finalStatus]

    if (outcome) {
      const reason = build.skip_reason ? ` (${build.skip_reason})` : ''
      core.setFailed(`${name}: ${finalStatus}${reason}`)
      throw new Error(`Build ${outcome}. Abort.`)
    }

    return false
  } catch (error) {
    core.error('Error fetching deployment status from Cloudflare API')
    core.error(error.message)
    core.setFailed('Failed to fetch deployment status')
    throw new Error(`Failed to fetch deployment status: ${error.message}`, {
      cause: error
    })
  }
}
