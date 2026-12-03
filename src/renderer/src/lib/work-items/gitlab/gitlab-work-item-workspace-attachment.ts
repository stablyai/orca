import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { foldComparableGitLabHost } from '../../../../../shared/git/remotes/git-remote-host-alias'
import type { GitLabProjectRef, GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import {
  parseGitLabIssueOrMRLink,
  type ProjectSlug
} from '../../../../../shared/new-workspace/gitlab-links'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment, Worktree } from '../../../../../shared/worktree/types'

export type GitLabWorkItemAttachmentRef = Pick<GitLabWorkItem, 'type' | 'number'> &
  Partial<Pick<GitLabWorkItem, 'repoId' | 'repoHostId' | 'url' | 'projectRef'>>

function gitLabProjectIdentityKey(slug: ProjectSlug | GitLabProjectRef): string {
  let host: string
  let port = ''
  try {
    const parsed = new URL(`https://${slug.host}`)
    host = foldComparableGitLabHost(parsed.hostname)
    port = parsed.port ? `:${parsed.port}` : ''
  } catch {
    const match = /^(.*):(\d+)$/.exec(slug.host)
    host = foldComparableGitLabHost(match ? match[1] : slug.host)
    port = match ? `:${match[2]}` : ''
  }
  const path = slug.path
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
  return `${host}${port}/${path}`
}

function slugFromWebUrl(webUrl: string | null | undefined): ProjectSlug | null {
  if (!webUrl) {
    return null
  }
  try {
    const parsed = new URL(webUrl)
    const path = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
    return path.includes('/') ? { host: parsed.host, path } : null
  } catch {
    return null
  }
}

function getAttachmentProjectSlug(attachment: WorkspaceAttachment): ProjectSlug | null {
  if (attachment.url) {
    const parsed = parseGitLabIssueOrMRLink(attachment.url, { allowLegacyIssuePath: true })
    if (parsed) {
      return parsed.slug
    }
  }
  const identity = attachment.taskSourceContext?.providerIdentity
  if (identity?.provider === 'gitlab') {
    return slugFromWebUrl(identity.webUrl)
  }
  return null
}

type AttachmentMatchKind = 'gitlab' | 'legacy-github-mislabeled'

function matchAttachmentToGitLabItem(
  worktree: Worktree,
  attachment: WorkspaceAttachment,
  item: GitLabWorkItemAttachmentRef,
  sourceKey: string | null
): AttachmentMatchKind | null {
  if (attachment.type !== item.type || attachment.number !== item.number) {
    return null
  }
  if (attachment.provider === 'gitlab') {
    const linkedSlug = getAttachmentProjectSlug(attachment)
    if (sourceKey && linkedSlug) {
      return gitLabProjectIdentityKey(linkedSlug) === sourceKey ? 'gitlab' : null
    }
    if (linkedSlug && !sourceKey) {
      return item.repoId && attachment.repoId === item.repoId && worktree.repoId === item.repoId
        ? 'gitlab'
        : null
    }
    return item.repoId &&
      worktree.repoId === item.repoId &&
      (!attachment.repoId || attachment.repoId === item.repoId)
      ? 'gitlab'
      : null
  }
  // Rescue pre-fix legacy self-hosted GitLab issue URLs misclassified as GitHub when stored.
  if (sourceKey && item.type === 'issue' && attachment.provider === 'github' && attachment.url) {
    const parsed = parseGitLabIssueOrMRLink(attachment.url, { allowLegacyIssuePath: true })
    if (parsed?.type === 'issue' && gitLabProjectIdentityKey(parsed.slug) === sourceKey) {
      return 'legacy-github-mislabeled'
    }
  }
  return null
}

type MatchCandidate = {
  worktree: Worktree
  hostMatches: boolean
  repoMatches: boolean
  isGitLabProvider: boolean
}

function isBetterCandidate(candidate: MatchCandidate, current: MatchCandidate): boolean {
  if (candidate.hostMatches !== current.hostMatches) {
    return candidate.hostMatches
  }
  if (candidate.repoMatches !== current.repoMatches) {
    return candidate.repoMatches
  }
  if (candidate.isGitLabProvider !== current.isGitLabProvider) {
    return candidate.isGitLabProvider
  }
  return candidate.worktree.lastActivityAt > current.worktree.lastActivityAt
}

/** Find the best non-archived workspace (worktree or folder workspace) attached to a GitLab issue or MR. */
export function findGitLabWorkItemWorkspaceAttachment(
  worktrees: readonly Worktree[],
  item: GitLabWorkItemAttachmentRef
): Worktree | null {
  const sourceSlug =
    (item.url ? parseGitLabIssueOrMRLink(item.url, { allowLegacyIssuePath: true })?.slug : null) ??
    item.projectRef ??
    null
  const sourceKey = sourceSlug ? gitLabProjectIdentityKey(sourceSlug) : null

  let best: MatchCandidate | null = null
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    let matchedGitLab = false
    let matchedLegacyMislabeled = false
    let attachmentRepoMatched = false
    for (const attachment of getWorkspaceAttachments(worktree)) {
      const kind = matchAttachmentToGitLabItem(worktree, attachment, item, sourceKey)
      if (!kind) {
        continue
      }
      if (kind === 'gitlab') {
        matchedGitLab = true
      } else {
        matchedLegacyMislabeled = true
      }
      if (item.repoId && attachment.repoId === item.repoId) {
        attachmentRepoMatched = true
      }
    }
    if (!matchedGitLab && !matchedLegacyMislabeled) {
      continue
    }
    const candidate: MatchCandidate = {
      worktree,
      hostMatches: Boolean(item.repoHostId && (worktree.hostId ?? 'local') === item.repoHostId),
      repoMatches: Boolean(
        item.repoId && (worktree.repoId === item.repoId || attachmentRepoMatched)
      ),
      isGitLabProvider: matchedGitLab
    }
    if (!best || isBetterCandidate(candidate, best)) {
      best = candidate
    }
  }
  return best?.worktree ?? null
}
