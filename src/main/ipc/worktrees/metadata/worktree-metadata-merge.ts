import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo, Worktree } from '../../../../shared/worktree/types'
import { DEFAULT_WORKSPACE_STATUS_ID } from '../../../../shared/workspace/status/workspace-statuses'
import { getLinkedWorkItemMetadata } from './worktree-linked-work-item-metadata'
import { normalizeWorkspaceCreatorProvenance } from '../../../../shared/workspace/identity/workspace-creator-provenance'
import { createWorktreeIdentity } from '../../../../shared/worktree/identity'
import { automaticWorktreeDisplayName } from '../../../../shared/worktree/metadata/display-name-provenance'
import { isLineageAdoptedWorktreeMeta } from '../../../../shared/worktree/lineage/lineage-adoption'

export function mergeWorktree(
  repoId: string,
  git: GitWorktreeInfo,
  meta: WorktreeMeta | undefined,
  defaultDisplayName?: string,
  precomputed?: { branchShort: string; automaticDisplayName: string }
): Worktree {
  const branchShort = precomputed?.branchShort ?? git.branch.replace(/^refs\/heads\//, '')
  const creatorProvenance = normalizeWorkspaceCreatorProvenance(meta?.creatorProvenance)
  const worktreeId = `${repoId}::${git.path}`
  const automaticDisplayName =
    precomputed?.automaticDisplayName ??
    automaticWorktreeDisplayName({
      branch: git.branch,
      projectName: defaultDisplayName,
      path: git.path
    })
  // CLI-created labels predate displayNameIsPinned but are still explicit names.
  const legacyCliDisplayNameIsPinned =
    meta?.displayNameIsPinned === undefined && meta?.cliProvenance?.kind === 'created-by-cli'
  return {
    id: worktreeId,
    ...(meta?.instanceId && meta.hostId
      ? {
          identity: createWorktreeIdentity({
            worktreeId,
            executionHostId: meta.hostId,
            instanceId: meta.instanceId
          })
        }
      : {}),
    ...(meta?.instanceId !== undefined ? { instanceId: meta.instanceId } : {}),
    repoId,
    ...(meta?.projectId !== undefined ? { projectId: meta.projectId } : {}),
    ...(meta?.hostId !== undefined ? { hostId: meta.hostId } : {}),
    ...(meta?.projectHostSetupId !== undefined
      ? { projectHostSetupId: meta.projectHostSetupId }
      : {}),
    ...(meta?.taskFolderId !== undefined ? { taskFolderId: meta.taskFolderId } : {}),
    ...(meta?.taskFolderRoot !== undefined ? { taskFolderRoot: meta.taskFolderRoot } : {}),
    ...(meta?.taskFolderMembers !== undefined ? { taskFolderMembers: meta.taskFolderMembers } : {}),
    ...(meta?.ephemeralVmCheckoutMode !== undefined
      ? { ephemeralVmCheckoutMode: meta.ephemeralVmCheckoutMode }
      : {}),
    ...(creatorProvenance ? { creatorProvenance } : {}),
    ...(isLineageAdoptedWorktreeMeta(meta) ? { lineageAdoptedAt: meta.lineageAdoptedAt } : {}),
    path: git.path,
    head: git.head,
    branch: git.branch,
    isBare: git.isBare,
    ...(git.isSparse === true ? { isSparse: true } : {}),
    ...(git.locked === true ? { locked: true } : {}),
    ...(git.lockReason ? { lockReason: git.lockReason } : {}),
    ...(git.prunable === true ? { prunable: true } : {}),
    ...(git.prunableReason ? { prunableReason: git.prunableReason } : {}),
    isMainWorktree: git.isMainWorktree,
    ...(git.removalError ? { removalError: git.removalError } : {}),
    ...(git.removing ? { removing: true } : {}),
    ...(git.removalRecorded ? { removalRecorded: true } : {}),
    // Automatic labels follow the live branch; persisted values are only authoritative when pinned.
    displayName:
      meta?.displayNameIsPinned === false
        ? automaticDisplayName
        : meta?.displayName || automaticDisplayName,
    displayNameMode:
      meta?.displayNameIsPinned === true || legacyCliDisplayNameIsPinned
        ? 'fixed'
        : meta?.displayNameIsPinned === false
          ? 'automatic'
          : meta?.displayName && meta.displayName.trim() !== branchShort
            ? 'fixed'
            : 'automatic',
    comment: meta?.comment || '',
    linkedIssue: meta?.linkedIssue ?? null,
    linkedPR: meta?.linkedPR ?? null,
    ...(meta?.suppressedGitHubPR !== undefined
      ? { suppressedGitHubPR: meta.suppressedGitHubPR }
      : {}),
    linkedLinearIssue: meta?.linkedLinearIssue ?? null,
    linkedLinearIssueWorkspaceId: meta?.linkedLinearIssueWorkspaceId ?? null,
    linkedLinearIssueOrganizationUrlKey: meta?.linkedLinearIssueOrganizationUrlKey ?? null,
    ...getLinkedWorkItemMetadata(meta),
    isArchived: meta?.isArchived ?? false,
    isUnread: meta?.isUnread ?? false,
    isPinned: meta?.isPinned ?? false,
    sortOrder: meta?.sortOrder ?? 0,
    ...(meta?.manualOrder !== undefined ? { manualOrder: meta.manualOrder } : {}),
    lastActivityAt: meta?.lastActivityAt ?? 0,
    ...(meta?.smartTier !== undefined ? { smartTier: meta.smartTier, smartAt: meta.smartAt } : {}),
    ...(meta?.lastTerminalUseAt !== undefined ? { lastTerminalUseAt: meta.lastTerminalUseAt } : {}),
    ...(meta?.createdAt !== undefined ? { createdAt: meta.createdAt } : {}),
    ...(meta?.createdWithAgent !== undefined ? { createdWithAgent: meta.createdWithAgent } : {}),
    ...(meta?.automationProvenance !== undefined
      ? { automationProvenance: meta.automationProvenance }
      : {}),
    ...(meta?.cliProvenance !== undefined ? { cliProvenance: meta.cliProvenance } : {}),
    ...(meta?.orchestrationProvenance !== undefined
      ? { orchestrationProvenance: meta.orchestrationProvenance }
      : {}),
    ...(meta?.botOwner !== undefined ? { botOwner: meta.botOwner } : {}),
    ...(meta?.pendingFirstAgentMessageRename !== undefined
      ? { pendingFirstAgentMessageRename: meta.pendingFirstAgentMessageRename }
      : {}),
    ...(meta?.firstAgentMessageRenameError !== undefined
      ? { firstAgentMessageRenameError: meta.firstAgentMessageRenameError }
      : {}),
    ...(git.isSparse === true
      ? {
          sparseDirectories: meta?.sparseDirectories,
          sparseBaseRef: meta?.sparseBaseRef,
          sparsePresetId: meta?.sparsePresetId
        }
      : {}),
    ...(meta?.baseRef !== undefined ? { baseRef: meta.baseRef } : {}),
    ...(meta?.pushTarget !== undefined ? { pushTarget: meta.pushTarget } : {}),
    ...(meta?.priorWorktreeIds !== undefined ? { priorWorktreeIds: meta.priorWorktreeIds } : {}),
    workspaceStatus: meta?.workspaceStatus ?? DEFAULT_WORKSPACE_STATUS_ID,
    diffComments: meta?.diffComments,
    mobileDiffReview: meta?.mobileDiffReview
  }
}
