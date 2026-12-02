import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import {
  assignTabToAgentTaskGroup,
  createAgentTaskGroup,
  deleteAgentTaskGroup,
  moveAgentTaskGroup,
  renameAgentTaskGroup,
  setAgentTaskGroupCollapsed,
  setAgentTaskGroupFolder,
  setAgentTaskGroupsListCollapsed,
  MAX_AGENT_TASK_GROUP_WORKSPACES,
  type AgentTaskGroupsByWorkspace,
  type WorkspaceAgentTaskGroups
} from '../../../../../shared/agent-task-groups/agent-task-groups'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { agentTaskGroupHostRow, selectWorkspaceAgentTaskGroups } from './agent-task-group-source'

type AgentTaskGroupActions = Pick<
  UISlice,
  | 'agentTaskGroupsByWorkspace'
  | 'agentTaskGroupLaunchChoiceByWorkspace'
  | 'setAgentTaskGroupLaunchChoice'
  | 'createAgentTaskGroup'
  | 'setAgentTaskGroupFolder'
  | 'setAgentTaskGroupsListCollapsed'
  | 'renameAgentTaskGroup'
  | 'deleteAgentTaskGroup'
  | 'moveAgentTaskGroup'
  | 'setAgentTaskGroupCollapsed'
  | 'assignTabToAgentTaskGroup'
>

export function createAgentTaskGroupActions(
  set: UISliceSet,
  get: UISliceGet
): AgentTaskGroupActions {
  const setOnThisDevice = (workspaceKey: string, next: WorkspaceAgentTaskGroups | null): void =>
    set((s) => {
      if (!next && !s.agentTaskGroupsByWorkspace[workspaceKey]) {
        return s
      }
      const map = { ...s.agentTaskGroupsByWorkspace }
      if (next) {
        map[workspaceKey] = next
      } else {
        delete map[workspaceKey]
      }
      return { agentTaskGroupsByWorkspace: map }
    })

  /** Whether each workspace's host last confirmed keeping groups, and its writes still in flight. */
  const hostConfirmedKeepsGroups = new Map<string, boolean>()
  const pendingHostWrites = new Map<string, number>()
  const showSaveRefused = (): void => {
    toast.error(
      translate(
        'auto.store.slices.ui.agentTaskGroupActions.saveRefused',
        "Couldn't save the task group change on this workspace's host."
      )
    )
  }
  /** A refused edit kept on this device, unless that would exceed the device's workspace cap. */
  const keepRefusedOnThisDevice = (
    workspaceKey: string,
    next: WorkspaceAgentTaskGroups | null
  ): void => {
    const map = get().agentTaskGroupsByWorkspace
    if (
      next &&
      !(workspaceKey in map) &&
      Object.keys(map).length >= MAX_AGENT_TASK_GROUP_WORKSPACES
    ) {
      // Normalization would drop this entry on the next load, so say so instead of keeping it.
      showSaveRefused()
      return
    }
    setOnThisDevice(workspaceKey, next)
  }

  /** Saves the workspace's whole set with its host; true when the update changed anything. */
  const apply = (
    workspaceKey: string,
    update: (state: AgentTaskGroupsByWorkspace) => AgentTaskGroupsByWorkspace
  ): boolean => {
    const state = get()
    const worktreeId = getWorktreeIdFromHostIdentity(workspaceKey)
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
    const hostRow = agentTaskGroupHostRow(state, worktreeId, executionHostId)
    const current = selectWorkspaceAgentTaskGroups(state, worktreeId, executionHostId)
    // Groups kept on this device are checked against all of them, so the workspace cap holds.
    const before: AgentTaskGroupsByWorkspace = !hostRow
      ? state.agentTaskGroupsByWorkspace
      : current
        ? { [workspaceKey]: current }
        : {}
    // Pure updates return the same map for no-ops, so unchanged state never schedules a write.
    const after = update(before)
    if (after === before) {
      return false
    }
    const next = after[workspaceKey] ?? null
    if (!hostRow) {
      setOnThisDevice(workspaceKey, next)
      return true
    }
    // Why: the meta update writes the row at once, so a second edit in flight must not read that
    // optimistic value as the host keeping groups. Use what the host confirmed before any pending write.
    const pending = pendingHostWrites.get(workspaceKey) ?? 0
    if (pending === 0) {
      hostConfirmedKeepsGroups.set(workspaceKey, hostRow.agentTaskGroups !== undefined)
    }
    pendingHostWrites.set(workspaceKey, pending + 1)
    const settleWrite = (): void => {
      const left = (pendingHostWrites.get(workspaceKey) ?? 1) - 1
      if (left > 0) {
        pendingHostWrites.set(workspaceKey, left)
      } else {
        pendingHostWrites.delete(workspaceKey)
      }
    }
    // The meta update shows the change at once and reverts it itself if the host refuses.
    void state
      .updateWorktreeMeta(
        worktreeId,
        { agentTaskGroups: next },
        executionHostId ? { executionHostId } : undefined
      )
      .then((result) => {
        settleWrite()
        if (result.ok) {
          // The host's copy now stands for this device's.
          hostConfirmedKeepsGroups.set(workspaceKey, true)
          setOnThisDevice(workspaceKey, null)
          return
        }
        if (hostConfirmedKeepsGroups.get(workspaceKey)) {
          // Why: the sidebar shows the host's groups, so a device copy of a refused edit would stay hidden.
          showSaveRefused()
          return
        }
        // A host too old to keep groups leaves them on this device.
        keepRefusedOnThisDevice(workspaceKey, next)
      }, settleWrite)
    return true
  }

  return {
    agentTaskGroupsByWorkspace: {},
    agentTaskGroupLaunchChoiceByWorkspace: {},
    setAgentTaskGroupLaunchChoice: (workspaceKey, groupId, activeTabId) =>
      set((s) => ({
        agentTaskGroupLaunchChoiceByWorkspace: {
          ...s.agentTaskGroupLaunchChoiceByWorkspace,
          [workspaceKey]: { groupId, activeTabId }
        }
      })),
    createAgentTaskGroup: (workspaceKey, name, folderPath) => {
      const id = createNonSecureContextUuid()
      const created = apply(workspaceKey, (state) =>
        createAgentTaskGroup(state, workspaceKey, {
          id,
          name,
          createdAt: Date.now(),
          folderPath
        })
      )
      return created ? id : null
    },
    setAgentTaskGroupFolder: (workspaceKey, groupId, folderPath) => {
      apply(workspaceKey, (state) =>
        setAgentTaskGroupFolder(state, workspaceKey, groupId, folderPath)
      )
    },
    setAgentTaskGroupsListCollapsed: (workspaceKey, collapsed) => {
      apply(workspaceKey, (state) =>
        setAgentTaskGroupsListCollapsed(state, workspaceKey, collapsed)
      )
    },
    renameAgentTaskGroup: (workspaceKey, groupId, name) => {
      apply(workspaceKey, (state) => renameAgentTaskGroup(state, workspaceKey, groupId, name))
    },
    deleteAgentTaskGroup: (workspaceKey, groupId) => {
      apply(workspaceKey, (state) => deleteAgentTaskGroup(state, workspaceKey, groupId))
    },
    moveAgentTaskGroup: (workspaceKey, groupId, offset) => {
      apply(workspaceKey, (state) => moveAgentTaskGroup(state, workspaceKey, groupId, offset))
    },
    setAgentTaskGroupCollapsed: (workspaceKey, groupId, collapsed) => {
      apply(workspaceKey, (state) =>
        setAgentTaskGroupCollapsed(state, workspaceKey, groupId, collapsed)
      )
    },
    assignTabToAgentTaskGroup: (workspaceKey, tabId, groupId) => {
      apply(workspaceKey, (state) => assignTabToAgentTaskGroup(state, workspaceKey, tabId, groupId))
    }
  }
}
