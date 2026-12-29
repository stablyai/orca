import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { acquire, release } from '../../execution/github-operation-slots'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { codeHostFailure } from '#shared/source-control/code-host-failure-copy'

const POLL_INTERVAL_MS = 1_000
const POLL_DEADLINE_MS = 180_000
// `gh api` ends its error line with the status; GitHub's own message may name another one.
const GH_API_HTTP_STATUS = /(?:^gh: HTTP |\(HTTP )(\d{3})\)?$/m

type AsyncMergeResponse = {
  status?: unknown
  message?: unknown
  details?: {
    message?: unknown
    uuid?: unknown
  }
  errors?: unknown
}

type AsyncMergeResult =
  | { kind: 'pending'; uuid: string }
  | { kind: 'success'; queued: boolean }
  | { kind: 'failure'; message: string }

export type GitHubPRStackMergeAction = 'direct_merge' | 'merge_queue'

function parseResponse(value: string): AsyncMergeResponse | null {
  try {
    return JSON.parse(value) as AsyncMergeResponse
  } catch {
    return null
  }
}

function errorResponseBody(error: unknown): AsyncMergeResponse | null {
  if (!error || typeof error !== 'object' || !('stdout' in error)) {
    return null
  }
  const stdout = (error as { stdout?: unknown }).stdout
  return parseResponse(Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout))
}

function classifyPollError(error: unknown): 'transient' | 'rate-limited' | 'other' {
  const { stderr } = extractExecError(error)
  const status = GH_API_HTTP_STATUS.exec(stderr)?.[1]
  if (status === '408' || status?.startsWith('5')) {
    return 'transient'
  }
  if (
    status === '429' ||
    ((!status || status === '403') && classifyGitHubUnavailable(stderr) === 'rate_limited')
  ) {
    return 'rate-limited'
  }
  return 'other'
}

// REST 4xx refusals carry GitHub's reason in `errors` or top-level `message`, not `details`.
function restErrorMessage(response: AsyncMergeResponse): string | null {
  if (Array.isArray(response.errors)) {
    for (const entry of response.errors) {
      const text =
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && 'message' in entry
            ? entry.message
            : null
      if (typeof text === 'string' && text.trim()) {
        return text.trim()
      }
    }
  }
  return typeof response.message === 'string' && response.message.trim()
    ? response.message.trim()
    : null
}

function classifyResult(response: AsyncMergeResponse): AsyncMergeResult {
  if (response.status === 'merged') {
    return { kind: 'success', queued: false }
  }
  if (response.status === 'enqueued') {
    return { kind: 'success', queued: true }
  }
  if (response.status === 'pending' && typeof response.details?.uuid === 'string') {
    return { kind: 'pending', uuid: response.details.uuid }
  }
  const message =
    typeof response.details?.message === 'string'
      ? response.details.message
      : (restErrorMessage(response) ?? 'GitHub could not merge this stack.')
  return { kind: 'failure', message }
}

function waitForNextPoll(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
}

async function runStackMergeCommand(
  command: string[],
  options: NonNullable<Parameters<typeof ghExecFileAsync>[1]>
) {
  await acquire()
  try {
    return await ghExecFileAsync(command, options)
  } finally {
    release()
  }
}

export async function mergeGitHubPRStack(args: {
  repository: GitHubApiRepository
  prNumber: number
  method: GitHubPRMergeMethod
  mergeAction: GitHubPRStackMergeAction
  headSha?: string
  ghOptions: GitHubRepoExecOptions
}): Promise<{ ok: true; queued?: boolean } | { ok: false; error: string }> {
  const endpoint = `repos/${args.repository.owner}/${args.repository.repo}/pulls/${args.prNumber}/merge-async`
  const command = ['api', '-X', 'PUT', endpoint, '-f', `merge_action=${args.mergeAction}`]
  if (args.mergeAction === 'direct_merge') {
    command.push('-f', `merge_method=${args.method}`)
  }
  if (args.headSha) {
    command.push('-f', `sha=${args.headSha}`)
  }

  let submitted: AsyncMergeResponse | null
  try {
    const { stdout } = await runStackMergeCommand(command, {
      ...args.ghOptions,
      ...githubHostExecOptions(args.repository)
    })
    submitted = parseResponse(stdout)
  } catch (error) {
    submitted = errorResponseBody(error)
    if (!submitted) {
      throw error
    }
  }
  if (!submitted) {
    return codeHostFailure('github.stackMergeInvalidResponse')
  }
  let result = classifyResult(submitted)
  if (result.kind === 'success') {
    return result.queued ? { ok: true, queued: true } : { ok: true }
  }
  if (result.kind === 'failure') {
    return { ok: false, error: result.message }
  }

  const uuid = encodeURIComponent(result.uuid)
  const deadline = Date.now() + POLL_DEADLINE_MS
  while (Date.now() < deadline) {
    await waitForNextPoll()
    let response: AsyncMergeResponse | null
    try {
      const { stdout } = await runStackMergeCommand(['api', `${endpoint}/${uuid}`], {
        ...args.ghOptions,
        ...githubHostExecOptions(args.repository),
        // This loop retries on its own and must stop at the first rate limit.
        idempotent: false
      })
      response = parseResponse(stdout)
    } catch (error) {
      // Why: the merge was submitted; a transient poll failure cannot make it fail.
      const failure = classifyPollError(error)
      if (failure === 'rate-limited') {
        return codeHostFailure('github.stackMergePending')
      }
      response = errorResponseBody(error)
      if (!response || failure === 'transient') {
        continue
      }
    }
    if (!response) {
      return codeHostFailure('github.stackMergeInvalidResponse')
    }
    result = classifyResult(response)
    if (result.kind === 'success') {
      return result.queued ? { ok: true, queued: true } : { ok: true }
    }
    if (result.kind === 'failure') {
      return { ok: false, error: result.message }
    }
  }
  return codeHostFailure('github.stackMergePending')
}
