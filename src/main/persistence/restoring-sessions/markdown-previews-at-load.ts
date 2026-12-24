import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { restoreSavedMarkdownPreviews } from '../../../shared/workspace-layout/persistence/restore-saved-markdown-previews'
import type { StoreRuntimeState } from '../loading-store/store-runtime-state'

type HeldLayouts = Parameters<StoreRuntimeState['heldLayouts']['set']>[1]

/** Main holds editor views in memory only; a preview's saved tab rebuilds the one it had. */
export function restoreMarkdownPreviewsAtLoad(
  state: PersistedState,
  heldLayouts: StoreRuntimeState['heldLayouts']
): PersistedState {
  try {
    return restoredState(state, heldLayouts)
  } catch (error) {
    // A lost preview view is no reason to refuse the profile.
    console.warn('[persistence] Could not restore markdown previews:', error)
    return state
  }
}

function restoredState(
  state: PersistedState,
  heldLayouts: StoreRuntimeState['heldLayouts']
): PersistedState {
  const held: [WorkspaceSessionPartitionId, HeldLayouts][] = []
  const restore = (
    saved: WorkspaceSessionState,
    hostId: WorkspaceSessionPartitionId
  ): WorkspaceSessionState => {
    const { session, views } = restoreSavedMarkdownPreviews(saved, hostId)
    const entries = Object.entries(views)
    if (entries.length > 0) {
      held.push([hostId, Object.fromEntries(entries.map(([key, tabs]) => [key, { views: tabs }]))])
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
  held.forEach(([hostId, layouts]) => heldLayouts.set(hostId, layouts))
  return changed ? { ...state, workspaceSession, workspaceSessionsByHostId } : state
}
