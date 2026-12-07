import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { mergeLocBlock, renderLocBlock, sumChangedFiles } from './pr-test-loc-table.mjs'

export const PR_FILES_PAGE_LIMIT = 3000
export const SKIP_WARNING_TITLE = 'PR test LoC skipped'
// Deadline for retries and their waits across counting and publication; first attempts rely on the 2-minute job timeout.
export const RETRY_WINDOW_MS = 60_000
// GitHub asks for at least a minute before retrying a secondary limit that gives no hint.
const UNHINTED_RATE_LIMIT_WAIT_MS = 60_000
// Room each retry needs for its own request and error-body read inside the shared window.
const ATTEMPT_RESERVE_MS = 10_000
const DIAGNOSTIC_READ_MS = 5_000
const MAX_ERROR_BODY_BYTES = 16 * 1024
// A stream whose cancel() never settles must not hold the run.
const CANCEL_GRACE_MS = 1_000
// GitHub's primary and secondary rate-limit messages; the loader in pr-test-loc.yml mirrors this.
const GITHUB_RATE_LIMIT_MESSAGE =
  /^(?:API rate limit exceeded|You have exceeded a secondary rate limit)/i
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

// rateLimited: a confirmed throttle. writeUncertain: a mutation may have applied. unclassified: a 403 without a recognizable GitHub message.
export class GitHubApiError extends Error {
  constructor(
    message,
    { status, rateLimited = false, writeUncertain = false, unclassified = false }
  ) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
    this.rateLimited = rateLimited
    this.writeUncertain = writeUncertain
    this.unclassified = unclassified
  }
}

function defaultSleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

// Monotonic clock for the window; wall clock only to compare against GitHub's epoch reset hint.
export function createRetryBudget({
  windowMs = RETRY_WINDOW_MS,
  attemptReserveMs = ATTEMPT_RESERVE_MS,
  diagnosticReadMs = DIAGNOSTIC_READ_MS,
  nowImpl = () => performance.now(),
  wallNowImpl = Date.now,
  sleepImpl = defaultSleep
} = {}) {
  const deadline = nowImpl() + windowMs
  const remaining = () => Math.max(0, deadline - nowImpl())
  return {
    now: nowImpl,
    wallNow: wallNowImpl,
    sleep: sleepImpl,
    remaining,
    diagnosticReadMs,
    // A retry must leave room for its own request and error-body read, not just the wait.
    fits: (waitMs) => waitMs + attemptReserveMs <= remaining(),
    // Rechecked after waking: a late wake must not start a retry it cannot finish.
    canStart: () => attemptReserveMs <= remaining()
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

function settleWithin(promise, milliseconds, timeoutValue) {
  let timer
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(timeoutValue), milliseconds)
    })
  ]).finally(() => clearTimeout(timer))
}

const READ_TIMED_OUT = Symbol('read timed out')

// Own the reader so a slow or huge error body is capped, cancelled and released instead of buffered.
// Bytes are copied into one bounded buffer; upstream chunks are never retained.
// state: 'complete' | 'truncated' | 'timed-out' | 'failed'.
export async function readErrorBody(
  response,
  timeoutMs,
  { maxBytes = MAX_ERROR_BODY_BYTES, now = () => performance.now() } = {}
) {
  const reader = response.body?.getReader()
  if (reader == null) {
    return { text: '', state: 'complete' }
  }
  const deadline = now() + timeoutMs
  const storage = new Uint8Array(maxBytes)
  let bytes = 0
  let state = 'complete'
  try {
    for (;;) {
      // Checked every chunk too: a stream that always has data ready would otherwise starve the timer.
      if (now() >= deadline) {
        state = 'timed-out'
        break
      }
      const read = reader.read()
      read.catch(() => {})
      const result = await settleWithin(read, Math.max(0, deadline - now()), READ_TIMED_OUT)
      // A read that settles after the deadline counts as late, whether it carries bytes or EOF.
      if (result === READ_TIMED_OUT || now() >= deadline) {
        state = 'timed-out'
        break
      }
      if (result.done) {
        break
      }
      const chunk = result.value
      if (chunk.byteLength === 0) {
        continue
      }
      const room = maxBytes - bytes
      storage.set(chunk.subarray(0, Math.min(room, chunk.byteLength)), bytes)
      if (chunk.byteLength > room) {
        bytes = maxBytes
        state = 'truncated'
        break
      }
      bytes += chunk.byteLength
    }
  } catch {
    state = 'failed'
  }
  if (state !== 'complete') {
    await settleWithin(
      reader.cancel().catch(() => {}),
      CANCEL_GRACE_MS,
      undefined
    )
  }
  try {
    reader.releaseLock()
  } catch {}
  return { text: new TextDecoder().decode(storage.subarray(0, bytes)), state }
}

const BODY_STATE_NOTES = {
  truncated: `<error body truncated at ${MAX_ERROR_BODY_BYTES} bytes>`,
  'timed-out': '<error body read timed out>',
  failed: '<error body unreadable>'
}

// Only a complete JSON body yields a message; partial or non-JSON text never counts as evidence.
function parseGitHubMessage({ text, state }) {
  if (state !== 'complete') {
    return undefined
  }
  try {
    const message = JSON.parse(text)?.message
    return typeof message === 'string' ? message : undefined
  } catch {
    return undefined
  }
}

// https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
async function describeFailure(response, { wallNow, readTimeoutMs, now }) {
  const header = (name) => response.headers.get(name)
  const arrivedWallMs = wallNow()
  const body = await readErrorBody(response, readTimeoutMs, { now })
  const wallNowMs = wallNow()
  const githubMessage = parseGitHubMessage(body)
  const retryAfterSeconds = parseSeconds(header('retry-after'))
  const resetSeconds = parseSeconds(header('x-ratelimit-reset'))
  const exhausted = header('x-ratelimit-remaining')?.trim() === '0'
  const rateLimited =
    response.status === 429 ||
    (response.status === 403 &&
      (exhausted ||
        retryAfterSeconds != null ||
        GITHUB_RATE_LIMIT_MESSAGE.test(githubMessage ?? '')))

  // Honor whichever valid hint asks for the longer wait; fall back to GitHub's one-minute guidance.
  const hintedWaits = []
  if (retryAfterSeconds != null) {
    hintedWaits.push(retryAfterSeconds * 1000)
  }
  // A reset already past on arrival is stale; one that passes during the body read means retry now.
  if (exhausted && resetSeconds != null && resetSeconds * 1000 > arrivedWallMs) {
    hintedWaits.push(Math.max(0, resetSeconds * 1000 - wallNowMs))
  }
  const waitMs = hintedWaits.length > 0 ? Math.max(...hintedWaits) : UNHINTED_RATE_LIMIT_WAIT_MS

  const detail = [
    boundedLogText(`${response.status} ${response.statusText}`),
    body.state === 'complete' ? undefined : `body=${BODY_STATE_NOTES[body.state]}`,
    githubMessage != null
      ? `message="${boundedLogText(githubMessage)}"`
      : body.text
        ? `body="${boundedLogText(body.text)}" (not a GitHub JSON message)`
        : undefined,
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
    unclassified: response.status === 403 && !rateLimited && githubMessage == null,
    waitMs,
    detail
  }
}

const UNCERTAIN_WRITE_NOTE =
  ' (write outcome uncertain: an earlier attempt failed with a server error and GitHub may have applied it)'

function isOurTimeout(error, signal) {
  return signal.aborted && (error?.name === 'TimeoutError' || error?.name === 'AbortError')
}

// mutation: never replayed (a replay would write a body computed before the wait); once it may have applied,
// no later failure can turn into a throttle skip or a clean denial.
// recovery: a request made to recover from an earlier failure, so even its first attempt spends the shared window.
async function requestGitHub(
  url,
  init,
  { action, fetchImpl, budget, mutation = false, recovery = false }
) {
  let writeMayHaveApplied = false
  let previous
  for (let attempt = 1; ; attempt += 1) {
    const isRetry = attempt > 1 || recovery
    let signal
    if (isRetry) {
      if (!budget.canStart()) {
        if (previous == null) {
          throw new GitHubApiError(
            `${action}: retry not started: the shared retry window ran out`,
            {
              status: undefined
            }
          )
        }
        previous.message += ' (retry not started: the shared retry window ran out while waiting)'
        throw previous
      }
      signal = AbortSignal.timeout(Math.floor(budget.remaining()))
    }
    let response
    try {
      response = await fetchImpl(url, signal == null ? init : { ...init, signal })
    } catch (error) {
      if (mutation) {
        throw new GitHubApiError(`${action}: request failed${UNCERTAIN_WRITE_NOTE}`, {
          status: undefined,
          writeUncertain: true
        })
      }
      if (!isRetry) {
        throw error
      }
      const reason = isOurTimeout(error, signal)
        ? 'retry did not finish inside the shared retry window'
        : `retry request failed (${boundedLogText(error?.message ?? error)})`
      throw new GitHubApiError(
        `${action}: ${reason}${writeMayHaveApplied ? UNCERTAIN_WRITE_NOTE : ''}`,
        { status: undefined, writeUncertain: writeMayHaveApplied }
      )
    }
    if (response.ok) {
      return response
    }
    const failure = await describeFailure(response, {
      now: budget.now,
      wallNow: budget.wallNow,
      readTimeoutMs: isRetry
        ? Math.min(budget.diagnosticReadMs, budget.remaining())
        : budget.diagnosticReadMs
    })
    const serverError = RETRYABLE_SERVER_STATUSES.has(response.status)
    writeMayHaveApplied ||= mutation && serverError
    previous = new GitHubApiError(
      `${action}: ${failure.detail}${writeMayHaveApplied ? UNCERTAIN_WRITE_NOTE : ''}`,
      {
        status: response.status,
        rateLimited: failure.rateLimited && !writeMayHaveApplied,
        writeUncertain: writeMayHaveApplied,
        unclassified: failure.unclassified
      }
    )
    let waitMs
    if (failure.rateLimited) {
      // Never replay a full PR body after a throttle wait: it would clobber edits made meanwhile.
      waitMs = mutation ? undefined : failure.waitMs
    } else if (serverError && !mutation) {
      waitMs = 1000 * 2 ** (attempt - 1)
    }
    if (waitMs == null || attempt >= MAX_ATTEMPTS || !budget.fits(waitMs)) {
      throw previous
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
    !error.unclassified
  )
}

// After a write that may have applied, every later failure reports it as uncertain, never a throttle or a denial.
function stillUncertain(error, action) {
  // Our own messages are already bounded; anything else is untrusted text bound for the log.
  const detail =
    error instanceof GitHubApiError
      ? error.message
      : `${action}: ${boundedLogText(error?.message ?? error)}`
  return new GitHubApiError(
    detail.includes(UNCERTAIN_WRITE_NOTE) ? detail : `${detail}${UNCERTAIN_WRITE_NOTE}`,
    { status: error?.status, writeUncertain: true }
  )
}

// Resolves to 'updated', 'current' or 'write-denied' (PATCH only); read failures, throttles and uncertain writes throw.
// A PATCH that fails with a server error is never replayed: the body is read again and the block merged into what is
// there now, so an edit made meanwhile survives. Only the read-to-write gap of each attempt remains (no If-Match).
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
  const readAction = `Failed to read PR #${pullNumber}`
  const writeAction = `Failed to update PR #${pullNumber}`
  const readBody = async (recovery) => {
    const response = await requestGitHub(
      url,
      { headers },
      { action: readAction, fetchImpl, budget, recovery }
    )
    return (await response.json()).body
  }

  let body = await readBody(false)
  let uncertain = null
  for (let attempt = 1; ; attempt += 1) {
    const nextBody = mergeLocBlock(body, totals)
    if (nextBody === (body ?? '')) {
      if (uncertain != null) {
        console.log(`Updated LoC header on PR #${pullNumber} (confirmed by reading it back).`)
        return 'updated'
      }
      console.log(`PR #${pullNumber} LoC header already current.`)
      return 'current'
    }
    try {
      await requestGitHub(
        url,
        {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ body: nextBody })
        },
        { action: writeAction, fetchImpl, budget, mutation: true, recovery: attempt > 1 }
      )
      console.log(`Updated LoC header on PR #${pullNumber}.`)
      return 'updated'
    } catch (error) {
      // A failed response can hide an applied write; read again before another write.
      const mayHaveApplied = error instanceof GitHubApiError && error.writeUncertain
      if (!mayHaveApplied && uncertain != null) {
        throw stillUncertain(error, writeAction)
      }
      if (!mayHaveApplied && isWriteDenied(error)) {
        console.log(
          `Skipping PR body update: token cannot write (likely a fork PR). ${error.message}`
        )
        return 'write-denied'
      }
      if (!mayHaveApplied) {
        throw error
      }
      uncertain = error
    }
    const waitMs = 1000 * 2 ** (attempt - 1)
    if (attempt >= MAX_ATTEMPTS || !budget.fits(waitMs)) {
      throw uncertain
    }
    console.error(
      `${uncertain.message}; reading the PR body again in ${Math.ceil(waitMs / 1000)}s.`
    )
    await budget.sleep(waitMs)
    try {
      body = await readBody(true)
    } catch (error) {
      throw stillUncertain(error, readAction)
    }
  }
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

// One budget spans counting and publication; deps are injectable so that sharing is testable.
export async function main(argv, { fetchImpl = fetch, budget = createRetryBudget() } = {}) {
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
        fetchImpl,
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
      fetchImpl,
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
