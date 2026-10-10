import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { getWorkspaceAttachments } from '../../../../shared/workspace-attachments/workspace-attachments'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorkspaceRowKindFacts } from '../../../../shared/worktree/visibility/workspace-kinds'

/** The idle `worktree.ps` row of a workspace that is no git worktree. */
export function folderWorkspacePsSummary(
  worktree: Worktree,
  repo: string
): RuntimeWorktreePsSummary {
  return {
    workspaceKind: 'folder-workspace',
    worktreeId: worktree.id,
    repoId: worktree.repoId,
    // The phone names a row's machine from hostId; without it an SSH folder reads as local.
    hostId: worktree.hostId,
    repo,
    path: worktree.path,
    branch: worktree.branch,
    isArchived: worktree.isArchived,
    isMainWorktree: worktree.isMainWorktree,
    hasHostSidebarActivity: false,
    ...getWorkspaceRowKindFacts(worktree, undefined),
    ...(worktree.botOwner ? { botOwner: worktree.botOwner } : {}),
    ...(worktree.instanceId !== undefined ? { worktreeInstanceId: worktree.instanceId } : {}),
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: worktree.displayName,
    workspaceStatus: worktree.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    sortOrder: worktree.sortOrder ?? 0,
    ...(worktree.manualOrder !== undefined ? { manualOrder: worktree.manualOrder } : {}),
    lastActivityAt: worktree.lastActivityAt,
    ...sortStampSummaryFields(worktree),
    ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {}),
    ...(worktree.creatorProvenance ? { creatorProvenance: worktree.creatorProvenance } : {}),
    ...(worktree.createdWithAgent ? { createdWithAgent: worktree.createdWithAgent } : {}),
    linkedIssue: worktree.linkedIssue ?? null,
    linkedPR: null,
    linkedLinearIssue: worktree.linkedLinearIssue ?? null,
    linkedGitLabMR: worktree.linkedGitLabMR ?? null,
    linkedGitLabIssue: worktree.linkedGitLabIssue ?? null,
    linkedItems: getWorkspaceAttachments(worktree),
    comment: worktree.comment,
    isPinned: worktree.isPinned,
    isActive: false,
    unread: worktree.isUnread,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: []
  }
}

export function sortStampSummaryFields(
  worktree: Pick<Worktree, 'smartTier' | 'smartAt'>
): Pick<RuntimeWorktreePsSummary, 'smartTier' | 'smartAt' | 'sortedByStamps'> {
  if (!ORCA_SIDEBAR_INPUTS_IS_MAIN) {
    return {}
  }
  return {
    sortedByStamps: true,
    ...(worktree.smartTier !== undefined
      ? { smartTier: worktree.smartTier, smartAt: worktree.smartAt }
      : {})
  }
}
