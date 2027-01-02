import { stripCredentialsFromMessage } from '#shared/git/remotes/git-remote-error'
import { redactString } from '#shared/observability/redactor'
import type { CreateHostedReviewResult } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { clipAtWord } from '#shared/text/surrogate-safe-text-slice'
import { HostedReviewApiRequestError } from './hosted-review-api-request'

const SERVER_REASON_MAX_LENGTH = 200

// gh: "GraphQL: <reason> (<path>)" or "HTTP 4xx: <reason> (<url>)", with a 422 cause on line two.
const GH_REASON_PATTERN =
  /^(?:[a-z ]+: )?(?:GraphQL|HTTP 4\d\d): (?:Validation Failed \(\S+\)\n)?(?!Validation Failed|Something went wrong)(.+)$/m
const GH_REASON_SOURCE_PATTERN = / \((?:createPullRequest|repository[\w.]*|https?:\/\/[^\s()]+)\)/g

// glab prints "POST <url>: <status> {message: [<reason>]}".
const GLAB_REASON_PATTERN = /\b(?:GET|POST)\s+https?:\/\/\S+: 4\d\d (\{[^]{1,1000})/i
// glab wraps at 120 columns, also after a hyphen inside a word.
const GLAB_WRAPPED_HYPHEN_PATTERN = /(\S-) *\n {2}(?=\S)/g

// Never `message`: it holds the command line, with the review's title and body.
function ownStderr(error: unknown): string {
  return error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
    ? stripAnsiEscapeSequences(error.stderr)
    : ''
}

export function ghServerReason(error: unknown): string | undefined {
  return GH_REASON_PATTERN.exec(ownStderr(error))?.[1].replace(GH_REASON_SOURCE_PATTERN, '')
}

export function glabServerReason(error: unknown): string | undefined {
  const stderr = ownStderr(error).replace(GLAB_WRAPPED_HYPHEN_PATTERN, '$1')
  return GLAB_REASON_PATTERN.exec(stderr)?.[1]
    .split('\n\n', 1)[0]
    .replace(/^\{(?:message|error): /, '')
    .replace(/[\]}]+\.?\s*$/, '')
    .replace(/[[\]{}]/g, '')
}

/** Gitea and Azure DevOps answer a refused request with `{"message": "<reason>"}`. */
export function apiServerReason(error: unknown): string | undefined {
  if (!(error instanceof HostedReviewApiRequestError) || !error.status || error.status >= 500) {
    return undefined
  }
  try {
    const body: unknown = JSON.parse(error.message)
    return typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof body.message === 'string'
      ? body.message
      : undefined
  } catch {
    return undefined
  }
}

/** Replaces the generic advice of a refused create with the server's own reason, if it gave one. */
export function withServerReason(
  result: CreateHostedReviewResult,
  shortLabel: 'PR' | 'MR',
  serverReason: string | undefined
): CreateHostedReviewResult {
  if (result.ok || (result.reason !== 'rejected' && result.reason !== 'create_failed')) {
    return result
  }
  const errorDetail = clipAtWord(
    redactString(stripCredentialsFromMessage(serverReason ?? '')),
    SERVER_REASON_MAX_LENGTH
  )
  return errorDetail
    ? { ...result, error: `Create ${shortLabel} failed: ${errorDetail}`, errorDetail }
    : result
}
