'use strict'

import assert from 'node:assert'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('../src/index.js', import.meta.url))
const previews = '/accounts/account/workers/workers/my-worker/previews'

const eventDir = mkdtempSync(join(tmpdir(), 'cloudflare-preview-url-'))

const requests = []
let stage
let server
let onStatusCheck

const deployment = () => ({
  id: 'd1',
  url: 'https://d1.cf-project.pages.dev',
  environment: 'preview',
  aliases: null,
  deployment_trigger: { metadata: { branch: 'feat/login' } },
  latest_stage: stage,
  source: { config: { repo_name: 'website' } }
})

function resultFor(url) {
  if (url.pathname.endsWith('/pages/projects/cf-project/deployments')) {
    return url.searchParams.has('page') ? [] : [deployment()]
  }
  if (url.pathname.endsWith('/pages/projects/cf-project/deployments/d1')) {
    return deployment()
  }
  if (url.pathname === `${previews}/feat%2Flogin`) {
    return { id: 'p1', name: 'feat/login', urls: [] }
  }
  if (url.pathname === `${previews}/p1/deployments`) {
    return url.searchParams.has('page')
      ? []
      : [{ id: 'w1', number: 1, urls: ['https://w1.acme.workers.dev'] }]
  }
  return null
}

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    requests.push(url.pathname)
    const result = resultFor(url)
    res.statusCode = result ? 200 : 404
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        success: Boolean(result),
        errors: result ? [] : [{ code: 10000, message: 'Not found' }],
        messages: [],
        result
      })
    )
    if (url.pathname.endsWith('/deployments/d1')) {
      onStatusCheck()
    }
  })
  await new Promise((resolve) => server.listen(0, resolve))
})

beforeEach(() => {
  requests.length = 0
  stage = { name: 'deploy', status: 'success' }
  onStatusCheck = () => {}
})

after(() => {
  server.close()
  rmSync(eventDir, { recursive: true })
})

const pages = { INPUT_CLOUDFLARE_PROJECT_ID: 'cf-project' }
const worker = { INPUT_CLOUDFLARE_WORKER_NAME: 'my-worker' }
const pullRequest = {
  GITHUB_REF: 'refs/pull/12/merge',
  GITHUB_HEAD_REF: 'feat/login'
}
// GitHub sets GITHUB_HEAD_REF to an empty string outside of pull requests.
const push = { GITHUB_REF: 'refs/heads/feat/login', GITHUB_HEAD_REF: '' }

function pullRequestFrom(repo) {
  const path = join(eventDir, 'event.json')
  writeFileSync(path, JSON.stringify({ pull_request: { head: { repo } } }))
  return { ...pullRequest, GITHUB_EVENT_PATH: path }
}

function runAction(env, signal) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry], {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_BASE_URL: `http://localhost:${server.address().port}`,
        CLOUDFLARE_API_TOKEN: 'token',
        CLOUDFLARE_ACCOUNT_ID: 'account',
        GITHUB_REPOSITORY: 'zentered/website',
        INPUT_ENVIRONMENT: 'preview',
        ...env
      },
      signal,
      timeout: 60000
    })
    // An aborted signal kills the child and emits an error.
    child.on('error', () => {})
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('close', (code, signal) => resolve({ code, signal, output }))
  })
}

test('action finds the Pages deployment of the head branch on pull_request', async () => {
  const { code, output } = await runAction({ ...pages, ...pullRequest })

  assert.equal(code, 0, output)
  assert.match(output, /name=preview_url::https:\/\/d1\.cf-project\.pages\.dev/)
})

test('action finds the Worker Preview of the head branch on pull_request', async () => {
  const { code, output } = await runAction({
    ...worker,
    ...pullRequest,
    INPUT_WAIT_UNTIL_READY: 'true'
  })

  assert.equal(code, 0, output)
  assert.equal(requests[0], `${previews}/feat%2Flogin`)
  assert.match(output, /name=preview_url::https:\/\/w1\.acme\.workers\.dev/)
})

test('action accepts a pull request from the same repository', async () => {
  const { code, output } = await runAction({
    ...pages,
    ...pullRequestFrom({ full_name: 'zentered/website' })
  })

  assert.equal(code, 0, output)
})

for (const repo of [{ full_name: 'someone/website' }, null]) {
  test(`action rejects a pull request from a fork: ${repo?.full_name ?? 'deleted'}`, async () => {
    const { code, output } = await runAction({
      ...pages,
      ...pullRequestFrom(repo)
    })

    assert.equal(code, 1, output)
    assert.match(output, /comes from a fork/)
    assert.equal(requests.length, 0)
  })
}

test('action keeps the base branch on pull_request_target', async () => {
  const { code, output } = await runAction({
    ...pages,
    ...pullRequestFrom({ full_name: 'someone/website' }),
    GITHUB_REF: 'refs/heads/feat/login',
    GITHUB_HEAD_REF: 'feat/other'
  })

  assert.equal(code, 0, output)
})

test('action uses the branch input on a pull request from a fork', async () => {
  const { code, output } = await runAction({
    ...pages,
    ...pullRequestFrom({ full_name: 'someone/website' }),
    INPUT_BRANCH: 'feat/login'
  })

  assert.equal(code, 0, output)
})

test('action uses the pushed branch on push', async () => {
  const { code, output } = await runAction({ ...pages, ...push })

  assert.equal(code, 0, output)
})

test('action prefers the branch input over the event branch', async () => {
  const { code, output } = await runAction({
    ...pages,
    GITHUB_REF: 'refs/pull/12/merge',
    GITHUB_HEAD_REF: 'feat/other',
    INPUT_BRANCH: 'feat/login'
  })

  assert.equal(code, 0, output)
})

test('action stops waiting for a Pages deployment after wait_timeout_minutes', async () => {
  stage = { name: 'build', status: 'active' }
  const { code, output } = await runAction({
    ...pages,
    ...push,
    INPUT_WAIT_UNTIL_READY: 'true',
    INPUT_WAIT_TIMEOUT_MINUTES: '0.005'
  })

  assert.equal(code, 1, output)
  assert.match(output, /::error::.*not ready after 0\.005 minutes/)
  assert.doesNotMatch(output, /name=preview_url/)
})

test('action stops waiting for a Worker Preview after wait_timeout_minutes', async () => {
  const { code, output } = await runAction({
    ...worker,
    GITHUB_REF: 'refs/heads/feat/unknown',
    INPUT_WAIT_UNTIL_READY: 'true',
    INPUT_WAIT_TIMEOUT_MINUTES: '0.05'
  })

  assert.equal(code, 1, output)
  assert.match(output, /::error::.*not ready after 0\.05 minutes/)
  assert.ok(requests.length >= 2, 'checks once more at the deadline')
})

test('action returns a deployment that gets ready within the timeout', async () => {
  stage = { name: 'build', status: 'active' }
  onStatusCheck = () => (stage = { name: 'deploy', status: 'success' })
  const { code, output } = await runAction({
    ...pages,
    ...push,
    INPUT_WAIT_UNTIL_READY: 'true',
    INPUT_WAIT_TIMEOUT_MINUTES: '1'
  })

  assert.equal(code, 0, output)
  assert.match(output, /build: active/)
  assert.match(output, /name=preview_url/)
})

test('action waits without a limit when wait_timeout_minutes is 0', async () => {
  stage = { name: 'build', status: 'active' }
  const controller = new AbortController()
  let checks = 0
  onStatusCheck = () => {
    checks++
    if (checks === 2) {
      controller.abort()
    }
  }
  const { signal, output } = await runAction(
    {
      ...pages,
      ...push,
      INPUT_WAIT_UNTIL_READY: 'true',
      INPUT_WAIT_TIMEOUT_MINUTES: '0'
    },
    controller.signal
  )

  assert.equal(signal, 'SIGTERM', output)
  assert.equal(checks, 2)
  assert.doesNotMatch(output, /not ready after/)
})

for (const value of ['-1', 'ten', 'Infinity']) {
  test(`action rejects wait_timeout_minutes: ${value}`, async () => {
    const { code, output } = await runAction({
      ...pages,
      ...push,
      INPUT_WAIT_TIMEOUT_MINUTES: value
    })

    assert.equal(code, 1, output)
    assert.match(output, /wait_timeout_minutes must be 0 or a positive number/)
    assert.equal(requests.length, 0)
  })
}
