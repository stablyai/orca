import type { ClassifiedError } from '../../../shared/errors/classified-error'
import type { GitLabMRInvolvement, MRListState } from '../../../shared/gitlab/gitlab-types'
import { isGitLabLabelFilter } from '../../../shared/gitlab/gitlab-label-names'

export type GitLabIssueListState = 'opened' | 'closed' | 'all'

export function normalizeGitLabPositiveInteger(
  value: unknown,
  fallback: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(Math.max(1, Math.trunc(value)), max)
}

export function normalizeGitLabMRListState(value: unknown): MRListState {
  return value === 'merged' || value === 'closed' || value === 'all' ? value : 'opened'
}

export function normalizeGitLabMRInvolvement(value: unknown): GitLabMRInvolvement | undefined {
  return value === 'authored' || value === 'reviewing' ? value : undefined
}

export function normalizeGitLabIssueListState(value: unknown): GitLabIssueListState {
  return value === 'closed' || value === 'all' ? value : 'opened'
}

// RPC/SSH callers bypass renderer limits; bound search bytes at this boundary too.
const GITLAB_SEARCH_QUERY_MAX_BYTES = 2048

export function normalizeGitLabSearchQuery(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return Buffer.byteLength(trimmed, 'utf8') > GITLAB_SEARCH_QUERY_MAX_BYTES ? undefined : trimmed
}

// Issue lists took no query before search, so an oversized one fails instead of listing unfiltered.
export function gitLabIssueSearchQueryError(value: unknown): ClassifiedError | undefined {
  return typeof value === 'string' &&
    Buffer.byteLength(value.trim(), 'utf8') > GITLAB_SEARCH_QUERY_MAX_BYTES
    ? { type: 'validation_error', message: 'This search is too long. Shorten it and try again.' }
    : undefined
}

// Refused rather than trimmed, so a caller never gets a broader list than it asked for.
export function gitLabLabelFilterError(value: unknown): ClassifiedError | undefined {
  return isGitLabLabelFilter(value)
    ? undefined
    : {
        type: 'validation_error',
        message: 'Labels must be distinct GitLab label names, at most 2 KB in all.'
      }
}

export function gitLabLabelsParam(labels: readonly string[] | undefined): string {
  return labels?.length ? `&labels=${encodeURIComponent(labels.join(','))}` : ''
}

export function normalizeGitLabIssueAssignee(value: unknown): '@me' | undefined {
  // Accept only the renderer-supported assignment filter, not arbitrary CLI flags.
  return value === '@me' ? '@me' : undefined
}

export function normalizeGitLabIssueListArgs(args: {
  state?: unknown
  assignee?: unknown
  limit?: unknown
  page?: unknown
  query?: unknown
}): {
  state: GitLabIssueListState
  assignee: '@me' | undefined
  limit: number
  page: number
  query: string | undefined
} {
  return {
    state: normalizeGitLabIssueListState(args.state),
    assignee: normalizeGitLabIssueAssignee(args.assignee),
    limit: normalizeGitLabPositiveInteger(args.limit, 20, 100),
    // GitLab pages are 1-based; the renderer translates its 0-based UI index.
    page: normalizeGitLabPositiveInteger(args.page, 1, 10_000),
    query: normalizeGitLabSearchQuery(args.query)
  }
}
