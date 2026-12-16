import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceAttachment, Worktree } from '../../../../../shared/worktree/types'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import { getProvenWorkspaceReferenceIdentity } from '../../../../../shared/workspace-attachments/workspace-reference-identity'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'

export function findComposerPrWorkspaces(
  worktrees: readonly Worktree[],
  repoId: string,
  hostId: ExecutionHostId,
  item: WorkspaceAttachment
): Worktree[] {
  if (item.provider !== 'github' || item.type !== 'pr') {
    return []
  }
  const identity = getProvenWorkspaceReferenceIdentity(item)
  if (!identity) {
    return []
  }
  return worktrees.filter(
    (worktree) =>
      worktree.repoId === repoId &&
      !worktree.isArchived &&
      !isWorktreeRetiredByRemoval(worktree) &&
      worktreeOwnerHostIds(worktree).includes(hostId) &&
      getWorkspaceAttachments(worktree).some(
        (linked) => getProvenWorkspaceReferenceIdentity(linked) === identity
      )
  )
}
