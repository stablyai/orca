import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getProvenWorkspaceReferenceIdentity } from '../../../../../shared/workspace-attachments/workspace-reference-identity'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { WorkspaceAttachment, Worktree } from '../../../../../shared/worktree/types'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { repoMatchesGitLabSlug } from '@/lib/workspace/search/worktrees/worktree-palette-gitlab-url-match'

type AttachedWorkspace = { worktree: Worktree; attachment: WorkspaceAttachment }

export type GitLabWorkItemWorkspaceIndex = ReadonlyMap<string, readonly AttachedWorkspace[]>

export function buildGitLabWorkItemWorkspaceIndex(
  worktrees: readonly Worktree[]
): GitLabWorkItemWorkspaceIndex {
  const index = new Map<string, AttachedWorkspace[]>()
  for (const worktree of worktrees) {
    if (worktree.isArchived || isWorktreeRetiredByRemoval(worktree)) {
      continue
    }
    for (const attachment of getWorkspaceAttachments(worktree)) {
      if (attachment.provider !== 'gitlab') {
        continue
      }
      const key = `${attachment.type}:${attachment.number}`
      const bucket = index.get(key)
      if (bucket) {
        bucket.push({ worktree, attachment })
      } else {
        index.set(key, [{ worktree, attachment }])
      }
    }
  }
  return index
}

function isItemRepoCheckout(worktree: Worktree, itemRepo: Repo | undefined): boolean {
  return (
    itemRepo !== undefined &&
    worktree.repoId === itemRepo.id &&
    worktreeOwnerMatchesHost(worktree, getRepoExecutionHostId(itemRepo))
  )
}

/** A number saved without a URL names an item in its own checkout's project. */
function matchesBareNumber(
  { worktree, attachment }: AttachedWorkspace,
  { projectRef }: GitLabWorkItem,
  itemRepo: Repo | undefined
): boolean {
  return (
    !attachment.url &&
    projectRef !== undefined &&
    isItemRepoCheckout(worktree, itemRepo) &&
    repoMatchesGitLabSlug(itemRepo, {
      host: projectRef.host,
      path: [projectRef.subfolder, projectRef.path].filter(Boolean).join('/')
    }) !== false
  )
}

/** The workspace attached to this exact host, project and number: the item's own checkouts first, then the latest used. */
export function findGitLabWorkItemWorkspace(
  index: GitLabWorkItemWorkspaceIndex,
  item: GitLabWorkItem,
  itemRepo: Repo | undefined
): Worktree | null {
  const candidates = index.get(`${item.type}:${item.number}`)
  if (!candidates) {
    return null
  }
  const itemIdentity = getProvenWorkspaceReferenceIdentity({
    provider: 'gitlab',
    type: item.type,
    number: item.number,
    url: item.url
  })
  let best: Worktree | null = null
  let bestIsItemRepo = false
  for (const candidate of candidates) {
    const { worktree, attachment } = candidate
    const identity = getProvenWorkspaceReferenceIdentity(attachment)
    if (identity ? identity !== itemIdentity : !matchesBareNumber(candidate, item, itemRepo)) {
      continue
    }
    const isItemRepo = isItemRepoCheckout(worktree, itemRepo)
    if (
      !best ||
      (isItemRepo === bestIsItemRepo ? worktree.lastActivityAt > best.lastActivityAt : isItemRepo)
    ) {
      best = worktree
      bestIsItemRepo = isItemRepo
    }
  }
  return best
}
