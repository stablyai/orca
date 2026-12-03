import type { AppState } from '@/store/types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { agentTaskGroupHostRow } from './agent-task-group-source'
import { offerAgentTaskGroupsToHost } from './agent-task-group-host-offer'
import { buildWorktreeMetaStateUpdate } from '../worktrees/metadata/worktree-meta-state-update'

type GroupStore = {
  getState: () => AppState
  setState: (update: (state: AppState) => Partial<AppState> | AppState) => void
}

const offeredToHost = new Set<string>()
/** Each workspace's move still in flight; edits wait for it so they never race the older set. */
const movesInFlight = new Map<string, Promise<void>>()

/** The workspace's move to its host while it is in flight; edits start once it settles. */
export function agentTaskGroupMoveInFlight(workspaceKey: string): Promise<void> | undefined {
  return movesInFlight.get(workspaceKey)
}

/**
 * Hands groups this device kept before hosts held them to each workspace's host, once per
 * workspace, so every connected device sees them. A host that already has groups keeps its own.
 */
export function moveDeviceAgentTaskGroupsToHosts(store: GroupStore): void {
  const state = store.getState()
  for (const [workspaceKey, groups] of Object.entries(state.agentTaskGroupsByWorkspace)) {
    if (offeredToHost.has(workspaceKey)) {
      continue
    }
    const worktreeId = getWorktreeIdFromHostIdentity(workspaceKey)
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
    const row = agentTaskGroupHostRow(state, worktreeId, executionHostId)
    if (!row) {
      // Not listed yet, or a folder workspace: those keep their groups on this device.
      continue
    }
    offeredToHost.add(workspaceKey)
    if (row.agentTaskGroups !== undefined) {
      // The host's set (even an emptied one) wins; a kept device copy could later bring cleared groups back.
      store.setState((s) => {
        if (!(workspaceKey in s.agentTaskGroupsByWorkspace)) {
          return s
        }
        const map = { ...s.agentTaskGroupsByWorkspace }
        delete map[workspaceKey]
        return { agentTaskGroupsByWorkspace: map }
      })
      continue
    }
    // Edits made on this device wait for this write. The host keeps a set another device saved
    // meanwhile, so this older copy never replaces it; the row then shows what the host kept.
    const move = offerAgentTaskGroupsToHost(store.getState(), workspaceKey, groups)
      .then((answer) => {
        if (!answer) {
          // The device copy stays; a later call may offer it again.
          offeredToHost.delete(workspaceKey)
          return
        }
        store.setState((s) => {
          const shown = buildWorktreeMetaStateUpdate(s, {
            worktreeId,
            updates: { agentTaskGroups: answer.groups },
            executionHostId
          })
          if (s.agentTaskGroupsByWorkspace[workspaceKey] !== groups) {
            return shown
          }
          const map = { ...s.agentTaskGroupsByWorkspace }
          delete map[workspaceKey]
          return { ...shown, agentTaskGroupsByWorkspace: map }
        })
      })
      .catch(() => {
        offeredToHost.delete(workspaceKey)
      })
      .finally(() => {
        if (movesInFlight.get(workspaceKey) === move) {
          movesInFlight.delete(workspaceKey)
        }
      })
    movesInFlight.set(workspaceKey, move)
  }
}
