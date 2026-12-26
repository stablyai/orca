import type { GitHubPRMergeMethod } from '../../../../shared/github/pull-requests/pull-request-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import { acquire, release } from '../../execution/github-operation-slots'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { errorMessage } from '#shared/errors/error-message'
import { isPlainRecord } from '#shared/validation/plain-record'
import { codeHostFailure } from '../../../../shared/source-control/code-host-failure-copy'

const POLL_INTERVAL_MS = 1_000
const MAX_POLLS = 180

type AsyncMergeResponse = {
  status?: unknown
  message?: unknown
  errors?: unknown
  details?: {
    message?: unknown
    uuid?: unknown
  }
}

type AsyncMergeResult =
  | { kind: 'pending'; uuid: string }
  | { kind: 'success'; queued: boolean }
  | { kind: 'failure'; message: string }

export type GitHubPRStackMergeAction = 'direct_merge' | 'merge_queue'

function parseResponse(value: string): AsyncMergeResponse | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isPlainRecord(parsed)) {
      return null
    }
    const details = isPlainRecord(parsed.details) ? parsed.details : undefined
    return {
      status: parsed.status,
      message: parsed.message,
      errors: parsed.errors,
      details: details ? { message: details.message, uuid: details.uuid } : undefined
    }
  } catch {
    return null
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function firstErrorMessage(errors: unknown): string | null {
  if (!Array.isArray(errors)) {
    return null
  }
  for (const entry of errors) {
    const value = isPlainRecord(entry) ? entry.message : entry
    const message = nonEmptyString(value)
    if (message) {
      return message
    }
  }
  return null
}

function errorResponseBody(error: unknown): AsyncMergeResponse | null {
  const { stdout } = extractExecError(error)
  return stdout ? parseResponse(stdout) : null
}

function parseHttpStatus(text: string, status: unknown): number | null {
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return status
  }
  const trimmedStatus = nonEmptyString(status)
  if (trimmedStatus && /^[1-5]\d{2}$/.test(trimmedStatus)) {
    return Number(trimmedStatus)
  }
  let last: number | null = null
  for (const match of text.matchAll(/\(HTTP\s+([1-5]\d{2})\)/gi)) {
    last = Number(match[1])
  }
  if (last !== null) {
    return last
  }
  for (const match of text.matchAll(/^gh:\s+HTTP\s+([1-5]\d{2})\b/gim)) {
    last = Number(match[1])
  }
  return last
}

function classifyPollError(
  error: unknown,
  response: AsyncMergeResponse | null
): 'retry' | 'pending' | 'fail' {
  const rawStatus = nonEmptyString(response?.status)
  if (rawStatus !== null && !/^\d{3}$/.test(rawStatus)) {
    return 'fail'
  }
  const { stderr } = extractExecError(error)
  const diagnostic = [stderr, errorMessage(error)].filter(Boolean).join('\n')
  const httpStatus = parseHttpStatus(diagnostic, response?.status)
  if (httpStatus !== null) {
    if (httpStatus === 408 || httpStatus >= 500) {
      return 'retry'
    }
    if (
      httpStatus === 429 ||
      (httpStatus === 403 &&
        classifyGitHubUnavailable(`${diagnostic}\n${nonEmptyString(response?.message) ?? ''}`) ===
          'rate_limited')
    ) {
      return 'pending'
    }
    return 'fail'
  }
  const unavailable = classifyGitHubUnavailable(diagnostic)
  if (unavailable === 'rate_limited') {
    return 'pending'
  }
  return !response || unavailable !== null ? 'retry' : 'fail'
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
    nonEmptyString(response.details?.message) ??
    firstErrorMessage(response.errors) ??
    nonEmptyString(response.message) ??
    'GitHub could not merge this stack.'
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
  for (let poll = 0; poll < MAX_POLLS; poll++) {
    await waitForNextPoll()
    let response: AsyncMergeResponse | null
    try {
      const { stdout } = await runStackMergeCommand(['api', `${endpoint}/${uuid}`], {
        ...args.ghOptions,
        ...githubHostExecOptions(args.repository),
        // Why: the poll loop retries 408/5xx/network errors itself and must stop on the first 429.
        idempotent: false
      })
      response = parseResponse(stdout)
    } catch (error) {
      // Why: the merge was submitted; a transient poll failure cannot make it fail.
      response = errorResponseBody(error)
      const pollError = classifyPollError(error, response)
      if (pollError === 'pending') {
        return codeHostFailure('github.stackMergePending')
      }
      if (pollError === 'retry') {
        continue
      }
      if (!response) {
        return {
          ok: false,
          error:
            nonEmptyString(extractExecError(error).stderr) ??
            nonEmptyString(errorMessage(error)) ??
            'GitHub could not merge this stack.'
        }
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
