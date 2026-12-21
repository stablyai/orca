import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { buildLocalWorkspaceIdMigrationMap } from '../../../../shared/window-ownership/window-claim-workspace-migration'
import { workspaceKeyOfRow } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getWindowOwnershipSnapshot,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'

/** Rekey active and deferred local selections before ownership reconciliation. */
export function rekeyActiveSelectionForMigratedLocalWorktrees(
  deferred?: { id: string; hostId: ExecutionHostId } | null
): boolean {
  const oldToNew = buildLocalWorkspaceIdMigrationMap(
    getWindowOwnershipSnapshot().migratedLocalWorktreeIds
  )
  if (oldToNew.size === 0) {
    return false
  }
  if (deferred?.hostId === LOCAL_EXECUTION_HOST_ID) {
    deferred.id = oldToNew.get(deferred.id) ?? deferred.id
  }
  const state = useAppStore.getState()
  const activeId = state.activeWorktreeId
  if (!activeId) {
    return false
  }
  const ref = workspaceRefForRenderer(activeId, state.activeWorkspaceExecutionHostId)
  if (ref.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const nextId = oldToNew.get(ref.workspaceKey)
  if (!nextId || nextId === activeId) {
    return false
  }
  const oldWorkspaceKey = workspaceKeyOfRow(activeId)
  const nextWorkspaceKey = workspaceKeyOfRow(nextId)
  useAppStore.setState((current) => {
    if (current.activeWorktreeId !== activeId) {
      return current
    }
    return {
      activeWorktreeId: nextId,
      ...(current.activeWorkspaceKey === activeId || current.activeWorkspaceKey === oldWorkspaceKey
        ? { activeWorkspaceKey: nextWorkspaceKey }
        : {})
    }
  })
  return true
}
