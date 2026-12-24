import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { restoreSavedMarkdownPreviews } from '../../../shared/workspace-layout/persistence/restore-saved-markdown-previews'
import type { StoreRuntimeState } from '../loading-store/store-runtime-state'

/** Main holds editor views in memory only; a preview's saved tab rebuilds the one it had. */
export function restoreMarkdownPreviewsAtLoad(
  state: PersistedState,
  heldLayouts: StoreRuntimeState['heldLayouts']
): PersistedState {
  const restore = (
    saved: WorkspaceSessionState,
    hostId: WorkspaceSessionPartitionId
  ): WorkspaceSessionState => {
    const { session, views } = restoreSavedMarkdownPreviews(saved, hostId)
    const held = Object.entries(views)
    if (held.length > 0) {
      heldLayouts.set(hostId, Object.fromEntries(held.map(([key, tabs]) => [key, { views: tabs }])))
    }
    return session
  }
  const workspaceSession = restore(state.workspaceSession, LOCAL_EXECUTION_HOST_ID)
  const workspaceSessionsByHostId = { ...state.workspaceSessionsByHostId }
  let changed = workspaceSession !== state.workspaceSession
  for (const hostId of savedSessionPartitionIds(state.workspaceSessionsByHostId)) {
    const saved = workspaceSessionsByHostId[hostId]
    if (saved && hostId !== LOCAL_EXECUTION_HOST_ID) {
      const session = restore(saved, hostId)
      changed ||= session !== saved
      workspaceSessionsByHostId[hostId] = session
    }
  }
  return changed ? { ...state, workspaceSession, workspaceSessionsByHostId } : state
}
