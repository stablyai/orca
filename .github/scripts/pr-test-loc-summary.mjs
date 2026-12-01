import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { mergeLocBlock, renderLocBlock, sumChangedFiles } from './pr-test-loc-table.mjs'

export const PR_FILES_PAGE_LIMIT = 3000

export function nextLink(linkHeader) {
  if (linkHeader == null || linkHeader.length === 0) {
    return undefined
  }

  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/)
    if (match != null) {
      return match[1]
    }
  }

  return undefined
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'orca-pr-test-loc',
    'X-GitHub-Api-Version': '2022-11-28'
  }
}

const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504])
const MAX_ATTEMPTS = 3
// Job timeout is 2 minutes: three requests x two retries must fit, so longer limits soft-skip instead.
const MAX_RATE_LIMIT_WAIT_MS = 15_000

export class GitHubApiError extends Error {
  constructor(message, { status, rateLimited }) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
    this.rateLimited = rateLimited
  }
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function readErrorMessage(response) {
  const text = await response.text().catch(() => '')
  try {
    const message = JSON.parse(text)?.message
    if (typeof message === 'string') {
      return message
    }
  } catch {}
  return text.slice(0, 300)
}

// https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#rate-limit-errors
async function describeFailure(response, nowMs) {
  const header = (name) => response.headers.get(name)
  const message = await readErrorMessage(response)
  const remaining = header('x-ratelimit-remaining')
  const reset = header('x-ratelimit-reset')
  const retryAfter = header('retry-after')
  const rateLimited =
    (response.status === 403 || response.status === 429) &&
    (remaining === '0' || retryAfter != null || /rate limit/i.test(message))

  let waitMs = 60_000
  if (retryAfter != null && Number.isFinite(Number(retryAfter))) {
    waitMs = Number(retryAfter) * 1000
  } else if (remaining === '0' && reset != null && Number.isFinite(Number(reset))) {
    waitMs = Math.max(0, Number(reset) * 1000 - nowMs)
  }

  const resetIso =
    reset != null && Number.isFinite(Number(reset))
      ? new Date(Number(reset) * 1000).toISOString()
      : 'n/a'
  const detail = [
    `${response.status} ${response.statusText}`.trim(),
    message ? `message="${message}"` : undefined,
    `ratelimit-resource=${header('x-ratelimit-resource') ?? 'n/a'}`,
    `remaining=${remaining ?? 'n/a'}/${header('x-ratelimit-limit') ?? 'n/a'}`,
    `reset=${resetIso}`,
    retryAfter != null ? `retry-after=${retryAfter}s` : undefined,
    `request-id=${header('x-github-request-id') ?? 'n/a'}`
  ]
    .filter(Boolean)
    .join(' ')
  return { rateLimited, waitMs, detail }
}

async function requestGitHub(url, init, { action, fetchImpl, sleepImpl, nowImpl = Date.now }) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetchImpl(url, init)
    if (response.ok) {
      return response
    }
    const failure = await describeFailure(response, nowImpl())
    const canRetry =
      attempt < MAX_ATTEMPTS &&
      (failure.rateLimited
        ? failure.waitMs <= MAX_RATE_LIMIT_WAIT_MS
        : RETRYABLE_SERVER_STATUSES.has(response.status))
    if (!canRetry) {
      throw new GitHubApiError(`${action}: ${failure.detail}`, {
        status: response.status,
        rateLimited: failure.rateLimited
      })
    }
    const waitMs = failure.rateLimited ? failure.waitMs : 1000 * 2 ** (attempt - 1)
    console.log(`${action}: ${failure.detail}; retrying in ${Math.ceil(waitMs / 1000)}s.`)
    await sleepImpl(waitMs)
  }
}

export async function listPullFiles({
  owner,
  repo,
  pullNumber,
  token,
  fetchImpl = fetch,
  sleepImpl = defaultSleep
}) {
  const files = []
  let url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100`

  while (url != null) {
    const response = await requestGitHub(
      url,
      { headers: githubHeaders(token) },
      { action: `Failed to list PR #${pullNumber} files`, fetchImpl, sleepImpl }
    )
    const page = await response.json()
    if (!Array.isArray(page)) {
      throw new Error(`Unexpected PR files payload for #${pullNumber}`)
    }
    files.push(...page)
    if (files.length >= PR_FILES_PAGE_LIMIT) {
      console.log(
        `PR #${pullNumber} file list hit GitHub's ${PR_FILES_PAGE_LIMIT}-file cap; totals may be short.`
      )
      return files.slice(0, PR_FILES_PAGE_LIMIT)
    }
    url = nextLink(response.headers.get('link'))
  }

  return files
}

function writeGithubOutput(totals) {
  const block = `${renderLocBlock(totals)}\n`
  const outputPath = process.env.GITHUB_OUTPUT
  if (outputPath != null) {
    appendFileSync(outputPath, `summary<<ORCA_PR_LOC_EOF\n${block}ORCA_PR_LOC_EOF\n`)
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (summaryPath != null) {
    appendFileSync(summaryPath, `${block}\n`)
  }
}

function isWriteDenied(error) {
  return error instanceof GitHubApiError && error.status === 403 && !error.rateLimited
}

export async function updatePullRequest({
  owner,
  repo,
  pullNumber,
  token,
  totals,
  fetchImpl = fetch,
  sleepImpl = defaultSleep
}) {
  const headers = githubHeaders(token)
  const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}`
  const options = { fetchImpl, sleepImpl }

  try {
    const response = await requestGitHub(
      url,
      { headers },
      { ...options, action: `Failed to read PR #${pullNumber}` }
    )
    const pull = await response.json()
    const nextBody = mergeLocBlock(pull.body, totals)
    if (nextBody === (pull.body ?? '')) {
      console.log(`PR #${pullNumber} LoC header already current.`)
      return 0
    }

    await requestGitHub(
      url,
      {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: nextBody })
      },
      { ...options, action: `Failed to update PR #${pullNumber}` }
    )
  } catch (error) {
    if (isWriteDenied(error)) {
      console.log(
        `Skipping PR body update: token cannot write (likely a fork PR). ${error.message}`
      )
      return 0
    }
    throw error
  }

  console.log(`Updated LoC header on PR #${pullNumber}.`)
  return 0
}

function resolveRepository() {
  const repository = process.env.GITHUB_REPOSITORY
  if (repository == null || !repository.includes('/')) {
    return undefined
  }
  const slash = repository.indexOf('/')
  return { owner: repository.slice(0, slash), repo: repository.slice(slash + 1) }
}

function resolveToken() {
  return process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
}

function printUsage() {
  console.error(
    `Usage: ${process.argv[1]} --from-pr <number> | --update-pr <number> [--files-json <file>] [--merge-body <file>]`
  )
}

async function main(argv) {
  let filesJsonPath
  let mergeBodyPath
  let fromPrNumber
  let updatePrNumber

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--files-json') {
      filesJsonPath = argv[i + 1]
      i += 1
      continue
    }
    if (arg === '--merge-body') {
      mergeBodyPath = argv[i + 1]
      i += 1
      continue
    }
    if (arg === '--from-pr') {
      fromPrNumber = argv[i + 1]
      i += 1
      continue
    }
    if (arg === '--update-pr') {
      updatePrNumber = argv[i + 1]
      i += 1
      continue
    }
    printUsage()
    return 2
  }

  const pullNumber = updatePrNumber ?? fromPrNumber
  if (
    (argv.includes('--files-json') && filesJsonPath == null) ||
    (argv.includes('--merge-body') && mergeBodyPath == null) ||
    (argv.includes('--from-pr') && fromPrNumber == null) ||
    (argv.includes('--update-pr') && updatePrNumber == null) ||
    (filesJsonPath == null && pullNumber == null)
  ) {
    printUsage()
    return 2
  }

  let files
  if (filesJsonPath != null) {
    files = JSON.parse(readFileSync(filesJsonPath, 'utf8'))
  } else {
    const repository = resolveRepository()
    const token = resolveToken()
    if (repository == null || token == null) {
      console.error('GITHUB_REPOSITORY and GITHUB_TOKEN are required to read a pull request.')
      return 2
    }
    files = await listPullFiles({
      ...repository,
      pullNumber: Number(pullNumber),
      token
    })
  }

  const totals = sumChangedFiles(files)
  writeGithubOutput(totals)

  if (mergeBodyPath != null) {
    process.stdout.write(mergeLocBlock(readFileSync(mergeBodyPath, 'utf8'), totals))
    return 0
  }

  console.log(renderLocBlock(totals))

  if (updatePrNumber == null) {
    return 0
  }

  const repository = resolveRepository()
  const token = resolveToken()
  if (repository == null || token == null) {
    console.error('GITHUB_REPOSITORY and GITHUB_TOKEN are required with --update-pr.')
    return 2
  }

  return updatePullRequest({
    ...repository,
    pullNumber: Number(updatePrNumber),
    token,
    totals
  })
}

if (process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      // The LoC table is informational and the next push recomputes it; failing (and rerunning) only burns more of the shared GITHUB_TOKEN budget.
      if (error instanceof GitHubApiError && error.rateLimited) {
        console.log(`::warning title=PR test LoC skipped::GitHub API rate limit. ${error.message}`)
        return
      }
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    })
}
