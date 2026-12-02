import type { AppState } from '@/store/types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { agentTaskGroupHostRow } from './agent-task-group-source'
import { writeAgentTaskGroupsToHost } from './agent-task-group-host-write'

type GroupStore = {
  getState: () => AppState
  setState: (update: (state: AppState) => Partial<AppState> | AppState) => void
}

const offeredToHost = new Set<string>()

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
    // Shares the edits' write order, so a later edit is not replaced by this older set.
    void writeAgentTaskGroupsToHost(store.getState, workspaceKey, groups)
      .then((result) => {
        if (!result.ok) {
          // The device copy stays; a later call may offer it again.
          offeredToHost.delete(workspaceKey)
          return
        }
        store.setState((s) => {
          if (s.agentTaskGroupsByWorkspace[workspaceKey] !== groups) {
            return s
          }
          const map = { ...s.agentTaskGroupsByWorkspace }
          delete map[workspaceKey]
          return { agentTaskGroupsByWorkspace: map }
        })
      })
      .catch(() => offeredToHost.delete(workspaceKey))
  }
}
