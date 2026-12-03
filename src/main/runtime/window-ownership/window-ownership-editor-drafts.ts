import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { OwnershipTransferredEditorDraft } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { RuntimeStore } from '../construction/runtime-store-contract'

/** Read flushed unsaved editor drafts from main's session partitions for transferred workspaces (Decision 4). */
export function readEditorDraftsForWorkspacesFromStore(
  store: RuntimeStore | null,
  workspaces: readonly WorkspaceIdentity[]
): OwnershipTransferredEditorDraft[] {
  if (!store?.getWorkspaceSession || workspaces.length === 0) {
    return []
  }
  const byHost = new Map<ExecutionHostId, string[]>()
  for (const identity of workspaces) {
    const hostId =
      normalizeExecutionHostId(getExecutionHostIdFromWorktreeHostIdentity(identity)) ??
      LOCAL_EXECUTION_HOST_ID
    const workspaceKey = getWorktreeIdFromHostIdentity(identity)
    const list = byHost.get(hostId)
    if (list) {
      list.push(workspaceKey)
    } else {
      byHost.set(hostId, [workspaceKey])
    }
  }
  const drafts: OwnershipTransferredEditorDraft[] = []
  for (const [hostId, workspaceKeys] of byHost) {
    const session = store.getWorkspaceSession(hostId)
    const openFilesByWorktree = session?.openFilesByWorktree
    if (!openFilesByWorktree) {
      continue
    }
    for (const workspaceKey of workspaceKeys) {
      const files = openFilesByWorktree[workspaceKey]
      if (!files) {
        continue
      }
      for (const file of files) {
        if (file.readOnly === true || typeof file.dirtyDraftContent !== 'string') {
          continue
        }
        drafts.push({
          worktreeId: workspaceKey,
          filePath: file.filePath,
          content: file.dirtyDraftContent,
          ...(file.lastKnownDiskSignature
            ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
            : {})
        })
      }
    }
  }
  return drafts
}
