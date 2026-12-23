# Cloudflare Preview URL

![Test](https://github.com/zentered/cloudflare-preview-url/workflows/Test/badge.svg)
![Release](https://github.com/zentered/cloudflare-preview-url/workflows/Publish/badge.svg)
[![semantic-release: conventional](https://img.shields.io/badge/semantic--release-conventional-e10079?logo=semantic-release)](https://github.com/semantic-release/semantic-release)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-yellow.svg)](https://conventionalcommits.org)

Retrieve the preview/deployment URL of a Cloudflare Pages project or a
Cloudflare Worker from the Cloudflare API, filtered by the repository and
branch. The URL can then be used for further end-to-end tests, link checks and
other PR integrations/actions.

## Usage

### API Token (recommended)

Navigate to the
[Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens) page and
create a new token with the following permissions:

- Account - Cloudflare Pages - Read
- Include - [your page]

For a Worker, use **Account - Workers Scripts - Read** instead.

Copy the token and add it to your repository secrets as `CLOUDFLARE_API_TOKEN`.

### Global API Key (legacy)

If you cannot use an API Token, you can authenticate with a
[Global API Key](https://dash.cloudflare.com/profile/api-tokens). Set your
Global API Key as `CLOUDFLARE_API_TOKEN` and also add `CLOUDFLARE_ACCOUNT_EMAIL`
with your Cloudflare account email. Do **not** mix these. If you're using an API
Token, leave `CLOUDFLARE_ACCOUNT_EMAIL` unset.

### Workflow template

```yaml
name: Cloudflare Preview URL
on:
  push:
    branches:
      - '**'
      - '!main'

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      # Optional: Add a sleep action to wait until the deployment is ready
      # or use wait_until_ready: true below
      - run: sleep 30

      - name: Get Cloudflare Preview URL
        uses: zentered/cloudflare-preview-url@v2.1.0
        id: cloudflare_preview_url
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        with:
          cloudflare_project_id: 'your-project-name'
          wait_until_ready: true

      - name: Use Preview URL
        run: echo "Preview URL: ${{ steps.cloudflare_preview_url.outputs.preview_url }}"
```

### Workers Previews

For a Worker that uses
[Previews](https://developers.cloudflare.com/workers/previews/) (Workers Builds
or `wrangler preview`), set `cloudflare_worker_name` instead of
`cloudflare_project_id`. The action reads the Preview named after the branch and
returns its latest deployment.

The API token needs the **Account - Workers Scripts - Read** permission.

```yaml
- name: Get Worker Preview URL
  uses: zentered/cloudflare-preview-url@v2.1.0
  id: worker_preview_url
  env:
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
  with:
    cloudflare_worker_name: 'your-worker-name'
    branch: ${{ github.head_ref || github.ref_name }}
    commit_hash: ${{ github.event.pull_request.head.sha || github.sha }}
    wait_until_ready: true
```

- `preview_url` is the deployment URL. It always points to this one deployment.
- `branch_url` is the Preview URL. It always points to the latest deployment of
  the branch.
- `wait_until_ready: true` polls every 5 seconds until the Preview and a
  matching deployment exist. A failed build creates no deployment, so the action
  waits until `wait_timeout_minutes` runs out. v2.1.0 has no such input and
  waits without a limit, so set `timeout-minutes` on the job.
- On `pull_request` events `github.sha` is a merge commit that Cloudflare does
  not build. The example passes the head commit instead.
- v2.1.0 does not detect the branch on `pull_request` events, so the example
  sets `branch`. Later versions detect it.
- `environment` does not apply to Workers.
- If you set a custom Preview name, pass it as `branch`.

## Environment Variables / Secrets

In your repository, go to "Settings" → "Secrets and variables" → "Actions" and
add the following secrets:

### Required Secrets

- **`CLOUDFLARE_API_TOKEN`** - Your Cloudflare API token (see
  [API Token setup](#api-token-recommended) above)
- **`CLOUDFLARE_ACCOUNT_ID`** - Your Cloudflare Account ID (find it in the URL:
  `https://dash.cloudflare.com/[account-id]/...`)

### Optional Secrets

- **`CLOUDFLARE_ACCOUNT_EMAIL`** - Your Cloudflare account email address (only
  for Global API Key authentication)

> **⚠️ Important:** Only set `CLOUDFLARE_ACCOUNT_EMAIL` if you are using a
> **Global API Key**. When this variable is present, the action switches from
> Bearer token authentication to API Key authentication. If you set
> `CLOUDFLARE_ACCOUNT_EMAIL` while using an **API Token**, authentication will
> fail. If you're using the recommended API Token approach, do **not** set
> `CLOUDFLARE_ACCOUNT_EMAIL`.

## Inputs

| Name                     | Requirement | Default     | Description                                                                                                                                  |
| ------------------------ | ----------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloudflare_project_id`  | one of      | -           | Cloudflare Pages project name (found in your Cloudflare Pages dashboard)                                                                     |
| `cloudflare_worker_name` | one of      | -           | Worker name or id. Reads a [Worker Preview](#workers-previews) instead of a Pages deployment                                                 |
| `wait_until_ready`       | optional    | `false`     | Wait until the Cloudflare deployment is ready before returning the URL                                                                       |
| `wait_timeout_minutes`   | optional    | `60`        | Minutes to wait with `wait_until_ready` before the action fails. Set to `0` to wait without a limit                                          |
| `environment`            | optional    | `preview`   | Filter by deployment environment (`preview` or `production`). Set to empty string to include all environments                                |
| `commit_hash`            | optional    | -           | Filter deployments by commit hash. Useful when the same branch has multiple deployments                                                      |
| `branch`                 | optional    | auto-detect | Override branch name for filtering. By default, the pull request head branch or the pushed branch. On `pull_request_target`, the base branch |

With `wait_until_ready: true`, the action fails when the Pages deployment has
failed, was canceled or was skipped, or when `wait_timeout_minutes` runs out.
The default of 60 minutes is three times Cloudflare's 20 minute build limit, to
leave room for queued builds. `timeout-minutes` on the job or step still applies
if it is shorter. v2.1.0 and earlier have no `wait_timeout_minutes` and wait
without a limit.

Right after a push, the newest deployment of the branch can still be the one for
the previous commit. To get only the deployment of the current commit, set
`commit_hash` to `${{ github.event.pull_request.head.sha || github.sha }}`.

On `pull_request` events from a fork, set `branch` or `commit_hash`. The action
fails without them, because the fork's branch can have the same name as a branch
of your repository.

A Pages deployment without a repository name in `source.config.repo_name`, such
as a direct upload from `wrangler pages deploy`, is matched on branch,
environment and commit hash only. A direct upload to the same project with the
same branch name can be returned. Set `commit_hash` to pin the result to one
commit.

## Outputs

| Name          | Description                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `preview_url` | A string with the unique URL of the deployment. Always set when a deployment is found, regardless of deployment status |
| `branch_url`  | The stable branch URL: the Pages branch alias or the Worker Preview URL. Empty when Cloudflare returns none            |

The action searches the newest 250 deployments of the project, newest first. It
stops at the first match. If none of them match, it fails with
`no matching builds found`.

## Example Use Cases

- **End-to-end Testing**: Use the preview URL to run automated tests against
  your deployment
- **Visual Regression Testing**: Integrate with tools like Percy, Chromatic, or
  BackstopJS
- **Link Checking**: Validate that all links work in your preview deployment
- **Performance Testing**: Run Lighthouse or other performance audits
- **Notifications**: Comment the preview URL on pull requests or send to Slack

## Compatibility

This action uses the official
[Cloudflare TypeScript SDK v7](https://github.com/cloudflare/cloudflare-typescript)
and is compatible with:

- The GitHub Actions `node24` runtime
- Cloudflare API v4: Pages deployments and Worker Previews
- Both API Token (recommended) and Global API Key authentication

## Contributing

See [CONTRIBUTING](CONTRIBUTING.md).

## License

See [LICENSE](LICENSE).
