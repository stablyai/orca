import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { mergeLocBlock, renderLocBlock, sumChangedFiles } from './pr-test-loc-table.mjs'

export const PR_FILES_PAGE_LIMIT = 3000
export const SKIP_WARNING_TITLE = 'PR test LoC skipped'
// One deadline for every request: the 2-minute job timeout also covers the bootstrap and Node startup.
export const RETRY_WINDOW_MS = 60_000
// GitHub asks for at least a minute before retrying a secondary limit that gives no hint.
const UNHINTED_RATE_LIMIT_WAIT_MS = 60_000
// Room each retry needs for its own request and error-body read inside the shared window.
const ATTEMPT_RESERVE_MS = 10_000
const DIAGNOSTIC_READ_MS = 5_000
const RETRYABLE_SERVER_STATUSES = new Set([500, 502, 503, 504])
const MAX_ATTEMPTS = 3
const MAX_LOGGED_TEXT = 200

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

// rateLimited: a confirmed throttle. writeUncertain: a mutation may have applied. bodyUnreadable: a 403 we could not classify.
export class GitHubApiError extends Error {
  constructor(
    message,
    { status, rateLimited = false, writeUncertain = false, bodyUnreadable = false }
  ) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
    this.rateLimited = rateLimited
    this.writeUncertain = writeUncertain
    this.bodyUnreadable = bodyUnreadable
  }
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function createRetryBudget({
  windowMs = RETRY_WINDOW_MS,
  attemptReserveMs = ATTEMPT_RESERVE_MS,
  diagnosticReadMs = DIAGNOSTIC_READ_MS,
  nowImpl = Date.now,
  sleepImpl = defaultSleep
} = {}) {
  const deadline = nowImpl() + windowMs
  const remaining = () => Math.max(0, deadline - nowImpl())
  return {
    now: nowImpl,
    sleep: sleepImpl,
    remaining,
    diagnosticReadMs,
    // A retry must leave room for its own request and error-body read, not just the wait.
    fits: (waitMs) => waitMs + attemptReserveMs <= remaining()
  }
}

// API text lands in logs and annotations: one bounded line that cannot open a workflow command.
export function boundedLogText(text, max = MAX_LOGGED_TEXT) {
  const flat = String(text)
    .replace(/\p{Cc}+/gu, ' ')
    .replaceAll('::', ': :')
    .replaceAll('`', "'")
    .trim()
  return flat.length > max ? `${flat.slice(0, max)}...` : flat
}

function parseSeconds(value) {
  const trimmed = value?.trim()
  return trimmed != null && /^\d{1,10}$/.test(trimmed) ? Number(trimmed) : undefined
}

async function readErrorMessage(response, timeoutMs) {
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), timeoutMs)
  })
  let text
  try {
    text = await Promise.race([response.text(), timeout])
  } catch {
    response.body?.cancel().catch(() => {})
    return { message: '', readFailed: true }
  } finally {
    clearTimeout(timer)
  }
  try {
    const message = JSON.parse(text)?.message
    if (typeof message === 'string') {
      return { message, readFailed: false }
    }
  } catch {}
  return { message: text, readFailed: false }
}

// https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
async function describeFailure(response, { nowMs, readTimeoutMs }) {
  const header = (name) => response.headers.get(name)
  const { message: rawMessage, readFailed } = await readErrorMessage(response, readTimeoutMs)
  const message = boundedLogText(rawMessage)
  const retryAfterSeconds = parseSeconds(header('retry-after'))
  const resetSeconds = parseSeconds(header('x-ratelimit-reset'))
  const exhausted = header('x-ratelimit-remaining')?.trim() === '0'
  const rateLimited =
    response.status === 429 ||
    (response.status === 403 &&
      (exhausted || retryAfterSeconds != null || /rate limit/i.test(rawMessage)))

  // Honor whichever valid hint asks for the longer wait; fall back to GitHub's one-minute guidance.
  const hintedWaits = []
  if (retryAfterSeconds != null) {
    hintedWaits.push(retryAfterSeconds * 1000)
  }
  if (exhausted && resetSeconds != null && resetSeconds * 1000 > nowMs) {
    hintedWaits.push(resetSeconds * 1000 - nowMs)
  }
  const waitMs = hintedWaits.length > 0 ? Math.max(...hintedWaits) : UNHINTED_RATE_LIMIT_WAIT_MS

  const detail = [
    boundedLogText(`${response.status} ${response.statusText}`),
    readFailed ? 'message=<error body unreadable>' : undefined,
    message ? `message="${message}"` : undefined,
    `ratelimit-resource=${boundedLogText(header('x-ratelimit-resource') ?? 'n/a', 40)}`,
    `remaining=${boundedLogText(header('x-ratelimit-remaining') ?? 'n/a', 20)}/${boundedLogText(header('x-ratelimit-limit') ?? 'n/a', 20)}`,
    `reset=${resetSeconds == null ? 'n/a' : new Date(resetSeconds * 1000).toISOString()}`,
    retryAfterSeconds == null ? undefined : `retry-after=${retryAfterSeconds}s`,
    `request-id=${boundedLogText(header('x-github-request-id') ?? 'n/a', 80)}`
  ]
    .filter(Boolean)
    .join(' ')
  return {
    rateLimited,
    bodyUnreadable: readFailed && response.status === 403 && !rateLimited,
    waitMs,
    detail
  }
}

const UNCERTAIN_WRITE_NOTE =
  ' (write outcome uncertain: an earlier attempt failed with a server error and GitHub may have applied it)'

// mutation: once a write may have applied, no later failure can turn into a throttle skip or a clean denial.
async function requestGitHub(url, init, { action, fetchImpl, budget, mutation = false }) {
  let writeMayHaveApplied = false
  for (let attempt = 1; ; attempt += 1) {
    const isRetry = attempt > 1
    let response
    try {
      response = await fetchImpl(
        url,
        isRetry ? { ...init, signal: AbortSignal.timeout(Math.max(1, budget.remaining())) } : init
      )
    } catch (error) {
      if (!isRetry) {
        throw error
      }
      throw new GitHubApiError(
        `${action}: retry did not finish inside the shared retry window (${boundedLogText(error?.message ?? error)})${writeMayHaveApplied ? UNCERTAIN_WRITE_NOTE : ''}`,
        { status: undefined, writeUncertain: writeMayHaveApplied }
      )
    }
    if (response.ok) {
      return response
    }
    const failure = await describeFailure(response, {
      nowMs: budget.now(),
      readTimeoutMs: isRetry
        ? Math.min(budget.diagnosticReadMs, Math.max(1, budget.remaining()))
        : budget.diagnosticReadMs
    })
    const serverError = RETRYABLE_SERVER_STATUSES.has(response.status)
    writeMayHaveApplied ||= mutation && serverError
    let waitMs
    if (failure.rateLimited) {
      // Never replay a full PR body after a throttle wait: it would clobber edits made meanwhile.
      waitMs = mutation ? undefined : failure.waitMs
    } else if (serverError) {
      waitMs = 1000 * 2 ** (attempt - 1)
    }
    if (waitMs == null || attempt >= MAX_ATTEMPTS || !budget.fits(waitMs)) {
      throw new GitHubApiError(
        `${action}: ${failure.detail}${writeMayHaveApplied ? UNCERTAIN_WRITE_NOTE : ''}`,
        {
          status: response.status,
          rateLimited: failure.rateLimited && !writeMayHaveApplied,
          writeUncertain: writeMayHaveApplied,
          bodyUnreadable: failure.bodyUnreadable
        }
      )
    }
    console.error(`${action}: ${failure.detail}; retrying in ${Math.ceil(waitMs / 1000)}s.`)
    await budget.sleep(waitMs)
  }
}

export async function listPullFiles({
  owner,
  repo,
  pullNumber,
  token,
  fetchImpl = fetch,
  budget = createRetryBudget()
}) {
  const files = []
  let url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100`

  while (url != null) {
    const response = await requestGitHub(
      url,
      { headers: githubHeaders(token) },
      { action: `Failed to list PR #${pullNumber} files`, fetchImpl, budget }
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
  return (
    error instanceof GitHubApiError &&
    error.status === 403 &&
    !error.rateLimited &&
    !error.writeUncertain &&
    !error.bodyUnreadable
  )
}

// Resolves to 'updated', 'current' or 'write-denied'; throttles and uncertain writes throw.
export async function updatePullRequest({
  owner,
  repo,
  pullNumber,
  token,
  totals,
  fetchImpl = fetch,
  budget = createRetryBudget()
}) {
  const headers = githubHeaders(token)
  const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}`

  try {
    const response = await requestGitHub(
      url,
      { headers },
      { action: `Failed to read PR #${pullNumber}`, fetchImpl, budget }
    )
    const pull = await response.json()
    const nextBody = mergeLocBlock(pull.body, totals)
    if (nextBody === (pull.body ?? '')) {
      console.log(`PR #${pullNumber} LoC header already current.`)
      return 'current'
    }

    await requestGitHub(
      url,
      {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: nextBody })
      },
      { action: `Failed to update PR #${pullNumber}`, fetchImpl, budget, mutation: true }
    )
  } catch (error) {
    if (isWriteDenied(error)) {
      console.log(
        `Skipping PR body update: token cannot write (likely a fork PR). ${error.message}`
      )
      return 'write-denied'
    }
    throw error
  }

  console.log(`Updated LoC header on PR #${pullNumber}.`)
  return 'updated'
}

function escapeAnnotationData(text) {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

function reportRateLimitSkip(stage, error) {
  const consequence =
    stage === 'counting'
      ? 'Counting was skipped'
      : 'Counting finished (see the table above) but publishing it to the PR body was skipped'
  const message = `${consequence} because GitHub rate-limited the API; the PR body LoC table may be stale or absent until a later push.`
  console.log(
    `::warning title=${SKIP_WARNING_TITLE}::${escapeAnnotationData(`${message} ${error.message}`)}`
  )
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (summaryPath != null) {
    appendFileSync(summaryPath, `### ${SKIP_WARNING_TITLE}\n\n${message}\n\n\`${error.message}\`\n`)
  }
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
  const budget = createRetryBudget()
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

  // Only the workflow's PR-body publication may turn a throttle green (env, not a flag, so older default-branch scripts ignore it).
  const softSkip = (stage, error) => {
    if (
      process.env.PR_TEST_LOC_WARN_ON_RATE_LIMIT !== '1' ||
      updatePrNumber == null ||
      mergeBodyPath != null ||
      !(error instanceof GitHubApiError && error.rateLimited)
    ) {
      throw error
    }
    reportRateLimitSkip(stage, error)
    return 0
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
    try {
      files = await listPullFiles({
        ...repository,
        pullNumber: Number(pullNumber),
        token,
        budget
      })
    } catch (error) {
      return softSkip('counting', error)
    }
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

  try {
    await updatePullRequest({
      ...repository,
      pullNumber: Number(updatePrNumber),
      token,
      totals,
      budget
    })
  } catch (error) {
    return softSkip('publication', error)
  }
  return 0
}

if (process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    })
}
