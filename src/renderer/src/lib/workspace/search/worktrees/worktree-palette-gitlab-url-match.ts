import { foldComparableGitLabHost } from '../../../../../../shared/git/remotes/git-remote-host-alias'
import {
  matchGitRemoteKeyParts,
  splitGitRemoteKey,
  type GitRemoteKeyParts
} from '../../../../../../shared/git/remotes/git-remote-identity'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  parseGitLabIssueOrMRLink,
  type ProjectSlug
} from '../../../../../../shared/new-workspace/gitlab-links'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type GitLabIssueOrMRLink = NonNullable<ReturnType<typeof parseGitLabIssueOrMRLink>>

function normalizeGitLabProjectTail(path: string): string {
  return path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
}

function normalizeGitLabLinkHost(host: string): string {
  const trimmed = host.trim().toLowerCase()
  const portMatch = /^(.*):(\d+)$/.exec(trimmed)
  if (!portMatch) {
    return foldComparableGitLabHost(trimmed)
  }
  const hostname = foldComparableGitLabHost(portMatch[1])
  const port = portMatch[2]
  return port === '80' || port === '443' ? hostname : `${hostname}:${port}`
}

/** Host + project path, matching how `GitRemoteIdentity.canonicalKey` is built. */
function gitLabProjectKeyParts(slug: ProjectSlug): GitRemoteKeyParts {
  return {
    host: foldComparableGitLabHost(slug.host.replace(/:\d+$/, '')),
    tail: normalizeGitLabProjectTail(slug.path)
  }
}

function gitLabLinkProjectKey(slug: ProjectSlug): string {
  return `${normalizeGitLabLinkHost(slug.host)}/${normalizeGitLabProjectTail(slug.path)}`
}

function gitLabLinksEqual(left: GitLabIssueOrMRLink, right: GitLabIssueOrMRLink): boolean {
  return (
    left.type === right.type &&
    left.number === right.number &&
    gitLabLinkProjectKey(left.slug) === gitLabLinkProjectKey(right.slug)
  )
}

/** Tri-state: `'unknown'` (no identity, or an unexpanded SSH host alias) stays permissive. */
function repoMatchesGitLabSlug(repo: Repo | undefined, slug: ProjectSlug): boolean | 'unknown' {
  const identityParts = splitGitRemoteKey(
    repo?.gitRemoteIdentity?.canonicalKey,
    foldComparableGitLabHost
  )
  if (!identityParts) {
    return 'unknown'
  }
  // Resolved identities re-probe after ~6h TTL, so project mismatches are authoritative. Accepted gap: only one remote is kept; preferred upstream hides a fork’s origin and rejects its bare-iid matches.
  return matchGitRemoteKeyParts(identityParts, gitLabProjectKeyParts(slug))
}

export function worktreeMatchesGitLabUrl(
  worktree: Worktree,
  link: GitLabIssueOrMRLink,
  repo: Repo | undefined,
  review: HostedReviewInfo | null | undefined
): boolean {
  const attachments = getWorkspaceAttachments(worktree).filter((item) => item.provider === 'gitlab')
  const attached = attachments.some((item) => {
    const itemUrl = item.url ? parseGitLabIssueOrMRLink(item.url) : null
    if (itemUrl) {
      return gitLabLinksEqual(itemUrl, link)
    }
    return (
      item.type === link.type &&
      item.number === link.number &&
      repoMatchesGitLabSlug(repo, link.slug) !== false
    )
  })
  const reviewUrl =
    review?.provider === 'gitlab' && review.url ? parseGitLabIssueOrMRLink(review.url) : null
  const legacyItem = worktree.linkedWorkItem
  const legacyNumberMatch =
    !legacyItem?.url &&
    legacyItem?.provider === 'gitlab' &&
    legacyItem.type === link.type &&
    legacyItem.number === link.number &&
    repoMatchesGitLabSlug(repo, link.slug) !== false
  return attached || legacyNumberMatch || Boolean(reviewUrl && gitLabLinksEqual(reviewUrl, link))
}
