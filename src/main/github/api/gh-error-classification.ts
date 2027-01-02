import type { ClassifiedError } from '#shared/errors/classified-error'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { classifiedCodeHostError as classified } from '#shared/source-control/code-host-failure-copy'

// No line end: a review appends the reasons from the JSON body to this line.
const REFUSAL_PATTERN = /^gh: (.+) \(HTTP 403\)/m
const READ_ONLY_TARGET_PATTERN = /\b(?:issue|conversation) is locked\b|\brepository was archived\b/i

/** GitHub's reason when a 403 is about a locked conversation or archived repository, not access. */
export function readOnlyTargetRefusal(stderr: string): string | undefined {
  const refusal = REFUSAL_PATTERN.exec(stderr)?.[1]
  return refusal && READ_ONLY_TARGET_PATTERN.test(refusal) ? refusal : undefined
}

export function classifyGhError(stderr: string): ClassifiedError {
  const s = stderr.toLowerCase()
  const trimmed = stderr.trim()
  const unavailable = classifyGitHubUnavailable(stderr)
  // Rate limits also carry HTTP 403; classify them before permission failures.
  if (unavailable === 'rate_limited') {
    return classified('rate_limited', 'github.rateLimited')
  }
  if (s.includes('http 403') || s.includes('resource not accessible')) {
    const refusal = readOnlyTargetRefusal(stderr)
    if (refusal) {
      return classified('permission_denied', 'invalidUpdate', refusal)
    }
    return classified('permission_denied', 'github.issuePermissionDenied')
  }
  if (s.includes('http 404') || s.includes('could not resolve to a repository')) {
    return classified('not_found', 'issueNotFound')
  }
  if (s.includes('has disabled issues')) {
    return classified('issues_disabled', 'github.issuesDisabled')
  }
  if (s.includes('http 422') || s.includes('validation failed')) {
    return classified('validation_error', 'invalidUpdate', trimmed)
  }
  // The shared classifier calls a 504 a server error and misses drops on an open connection.
  if (
    unavailable === 'network' ||
    s.includes('timeout') ||
    /\bnetwork (?:is (?:down|unreachable)|name is no longer available)\b/.test(s)
  ) {
    return classified('network_error', 'networkError')
  }
  return classified('unknown', 'issueUpdateFailed', trimmed)
}

// Shared classification uses mutation copy; list banners need read-specific wording.
export function classifyListIssuesError(stderr: string): ClassifiedError {
  const c = classifyGhError(stderr)
  const trimmed = stderr.trim()
  const readMessages: Record<ClassifiedError['type'], string> = {
    permission_denied:
      "You don't have permission to read issues for this repository. Check your GitHub token scopes.",
    not_found: 'Repository not found.',
    issues_disabled: 'Issues are disabled on this repository.',
    validation_error: `Invalid request — ${trimmed}`,
    rate_limited: 'GitHub rate limit hit. Try again in a few minutes.',
    network_error: 'Network error — check your connection.',
    unknown: `Failed to load issues: ${trimmed}`
  }
  return { type: c.type, message: readMessages[c.type] }
}

export type PullRequestUpdateAction =
  | 'github.pullRequestUpdateFailed'
  | 'github.autoMergeEnableFailed'
  | 'github.autoMergeDisableFailed'
  | 'github.mergeQueueAddFailed'

// Why: gh names the PR as "owner/repo#12 (title)", and a title like "Fix timeout" is not a failure reason.
const QUOTED_PULL_REQUEST_PATTERN = /\bPull request \S+#\d+(?: \(.*\))?/g

// Preserve classification while using PR-specific wording; `action` names the operation for unknown failures.
export function classifyPullRequestUpdateError(
  stderr: string,
  action: PullRequestUpdateAction = 'github.pullRequestUpdateFailed'
): ClassifiedError {
  const c = classifyGhError(stderr.replace(QUOTED_PULL_REQUEST_PATTERN, ''))
  const trimmed = stderr.trim()
  switch (c.type) {
    case 'permission_denied':
      return c.code === 'invalidUpdate'
        ? c
        : classified(c.type, 'github.pullRequestPermissionDenied')
    case 'not_found':
      return classified(c.type, 'github.pullRequestNotFound')
    case 'validation_error':
      return classified(c.type, 'invalidUpdate', trimmed)
    case 'unknown':
      return classified(c.type, action, trimmed)
    case 'issues_disabled':
    case 'rate_limited':
    case 'network_error':
      return c
  }
}

// Pagination needs typed failures so an outage cannot masquerade as end-of-data.
export function classifyListPrsError(stderr: string): ClassifiedError {
  const c = classifyGhError(stderr)
  return { type: c.type, message: `Failed to load pull requests: ${stderr.trim()}` }
}

// GitHub also answers 403 for a single run it won't restart: still going, over a month old.
const NO_ACCESS_PATTERN = /admin rights|permission|access|scope/i

// Preserve classification while naming the rerun operation.
export function classifyRerunChecksError(stderr: string): ClassifiedError {
  const c = classifyGhError(stderr)
  const trimmed = stderr.trim()
  switch (c.type) {
    case 'permission_denied': {
      const refusal = REFUSAL_PATTERN.exec(stderr)?.[1]
      return refusal && !NO_ACCESS_PATTERN.test(stderr)
        ? classified('validation_error', 'github.rerunRejected', refusal)
        : classified(c.type, 'github.rerunPermissionDenied')
    }
    case 'not_found':
      return classified(c.type, 'github.rerunTargetNotFound')
    case 'validation_error':
      return classified(c.type, 'github.rerunRejected', trimmed)
    case 'issues_disabled':
    case 'unknown':
      return classified(c.type, 'github.rerunFailed', trimmed)
    case 'rate_limited':
    case 'network_error':
      return c
  }
}
