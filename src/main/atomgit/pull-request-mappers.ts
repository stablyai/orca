import type {
  CheckStatus,
  PRMergeableState
} from '../../shared/github/pull-requests/pull-request-types'

/**
 * AtomGit v5 pull request shape (https://docs.atomgit.com). PR numbers are integers;
 * `head.repo.path` is the source repository path for cross-repo branches.
 */
export type RawAtomGitPullRequest = {
  number?: number
  title?: string
  state?: string | null
  html_url?: string | null
  updated_at?: string | null
  merged_at?: string | null
  closed_at?: string | null
  draft?: boolean | null
  head?: {
    ref?: string | null
    sha?: string | null
    repo?: { path?: string | null; name?: string | null } | null
  } | null
  base?: {
    ref?: string | null
    repo?: { path?: string | null; name?: string | null } | null
  } | null
}

export type AtomGitPullRequestInfo = {
  number: number
  title: string
  state: 'open' | 'closed' | 'merged' | 'draft'
  url: string
  status: CheckStatus
  updatedAt: string
  mergeable: PRMergeableState
  headSha?: string
}

export function mapAtomGitPullRequestState(
  raw: Pick<RawAtomGitPullRequest, 'merged_at' | 'state' | 'draft'>
): AtomGitPullRequestInfo['state'] {
  if (raw.merged_at) {
    return 'merged'
  }
  // AtomGit reports open PRs as "opened" (some revisions "open"); closed PRs as "closed".
  const state = raw.state?.trim().toLowerCase()
  if (state === 'closed') {
    return 'closed'
  }
  // Drafts retain their flag while open; terminal states take precedence above.
  if (raw.draft) {
    return 'draft'
  }
  return 'open'
}

export function mapAtomGitMergeable(): PRMergeableState {
  // The list/read payload does not carry a mergeable field (only the issue-linked
  // pull_requests enhanced mode returns can_merge_check), so keep it unknown.
  return 'UNKNOWN'
}

export function mapAtomGitPullRequest(
  raw: RawAtomGitPullRequest,
  status: CheckStatus
): AtomGitPullRequestInfo | null {
  if (typeof raw.number !== 'number' || !raw.title || !raw.html_url) {
    return null
  }
  const headSha = raw.head?.sha?.trim()
  return {
    number: raw.number,
    title: raw.title,
    state: mapAtomGitPullRequestState(raw),
    url: raw.html_url,
    status,
    updatedAt: raw.updated_at ?? '',
    mergeable: mapAtomGitMergeable(),
    ...(headSha ? { headSha } : {})
  }
}
