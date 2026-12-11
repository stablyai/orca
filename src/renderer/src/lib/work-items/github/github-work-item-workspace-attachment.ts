import type { Repo } from '../../../../../shared/repository/repo-types'
import { normalizeGitRemoteUrl } from '../../../../../shared/git/remotes/git-remote-identity'
import { getWorkspaceAttachmentUrlScope } from '../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import type { Worktree } from '../../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

type GitHubWorkItemType = GitHubWorkItem['type']

type IndexedGitHubWorkItemAttachment = {
  worktree: Worktree
  itemRepoId: string | undefined
  linkedSlugKey: string | null
}

export type GitHubWorkItemWorkspaceAttachmentIndex = Map<string, IndexedGitHubWorkItemAttachment[]>

/** Pre-indexes GitHub workspace attachments once per worktree list for O(1) per-row lookups. */
export function buildGithubWorkItemWorkspaceAttachmentIndex(
  worktrees: readonly Worktree[]
): GitHubWorkItemWorkspaceAttachmentIndex {
  const index: GitHubWorkItemWorkspaceAttachmentIndex = new Map()
  for (const worktree of worktrees) {
    if (worktree.isArchived) {
      continue
    }
    for (const item of getWorkspaceAttachments(worktree)) {
      if (item.provider !== 'github' || item.number == null) {
        continue
      }
      const key = `${item.type}:${item.number}`
      const linked = item.url ? parseGitHubIssueOrPRLink(item.url) : null
      const entry: IndexedGitHubWorkItemAttachment = {
        worktree,
        itemRepoId: item.repoId,
        linkedSlugKey: linked ? githubRepoIdentityKey(linked.slug) : null
      }
      const bucket = index.get(key)
      if (bucket) {
        bucket.push(entry)
      } else {
        index.set(key, [entry])
      }
    }
  }
  return index
}

export function lookupGithubWorkItemWorkspaceAttachment(
  index: GitHubWorkItemWorkspaceAttachmentIndex,
  repoId: string | null | undefined,
  type: GitHubWorkItemType,
  number: number,
  sourceUrl?: string
): Worktree | null {
  if (!repoId) {
    return null
  }
  const candidates = index.get(`${type}:${number}`)
  if (!candidates) {
    return null
  }
  const source = sourceUrl ? parseGitHubIssueOrPRLink(sourceUrl) : null
  const sourceSlugKey = source ? githubRepoIdentityKey(source.slug) : null
  for (const candidate of candidates) {
    if (sourceSlugKey && candidate.linkedSlugKey) {
      if (sourceSlugKey === candidate.linkedSlugKey) {
        return candidate.worktree
      }
      continue
    }
    if (candidate.linkedSlugKey && !sourceSlugKey) {
      if (candidate.itemRepoId === repoId && candidate.worktree.repoId === repoId) {
        return candidate.worktree
      }
      continue
    }
    if (
      candidate.worktree.repoId === repoId &&
      (!candidate.itemRepoId || candidate.itemRepoId === repoId)
    ) {
      return candidate.worktree
    }
  }
  return null
}

export function findGithubWorkItemWorkspaceAttachment(
  worktrees: readonly Worktree[],
  repoId: string | null | undefined,
  type: GitHubWorkItemType,
  number: number,
  sourceUrl?: string
): Worktree | null {
  if (!repoId) {
    return null
  }

  const source = sourceUrl ? parseGitHubIssueOrPRLink(sourceUrl) : null
  return (
    worktrees.find((worktree) => {
      if (worktree.isArchived) {
        return false
      }

      return getWorkspaceAttachments(worktree).some((item) => {
        if (item.provider !== 'github' || item.type !== type || item.number !== number) {
          return false
        }
        const linked = item.url ? parseGitHubIssueOrPRLink(item.url) : null
        if (source && linked) {
          return githubRepoIdentityKey(source.slug) === githubRepoIdentityKey(linked.slug)
        }
        if (linked && !source) {
          return item.repoId === repoId && worktree.repoId === repoId
        }
        return worktree.repoId === repoId && (!item.repoId || item.repoId === repoId)
      })
    }) ?? null
  )
}

export function findGithubPrWorkspaceAttachment(
  worktrees: readonly Worktree[],
  repoId: string | null | undefined,
  prNumber: number,
  sourceUrl?: string
): Worktree | null {
  return findGithubWorkItemWorkspaceAttachment(worktrees, repoId, 'pr', prNumber, sourceUrl)
}

export function findGithubIssueWorkspaceAttachment(
  worktrees: readonly Worktree[],
  repoId: string | null | undefined,
  issueNumber: number,
  sourceUrl?: string
): Worktree | null {
  return findGithubWorkItemWorkspaceAttachment(worktrees, repoId, 'issue', issueNumber, sourceUrl)
}

export function worktreeMatchesGitHubNumber(
  worktree: Worktree,
  number: number,
  repo: Repo | undefined
): boolean {
  return getWorkspaceAttachments(worktree).some((item) => {
    if (item.provider !== 'github' || item.number !== number) {
      return false
    }
    // A folder has no checkout repository; its attachments define the source.
    if (parseWorkspaceKey(worktree.id)?.type === 'folder') {
      return true
    }
    if (item.repoId && item.repoId !== worktree.repoId) {
      return false
    }
    if (item.taskSourceContext?.repoId && item.taskSourceContext.repoId !== worktree.repoId) {
      return false
    }
    if (!item.url) {
      return true
    }
    const remoteKey = repo?.gitRemoteIdentity?.canonicalKey
    return Boolean(
      remoteKey && normalizeGitRemoteUrl(getWorkspaceAttachmentUrlScope(item)) === remoteKey
    )
  })
}
