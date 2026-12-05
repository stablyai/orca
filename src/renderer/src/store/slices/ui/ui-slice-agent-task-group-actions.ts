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
import { pendingAgentTaskGroups, writeAgentTaskGroupsToHost } from './agent-task-group-host-write'
import {
  agentTaskGroupHostAnsweredMove,
  agentTaskGroupMoveInFlight
} from './agent-task-group-host-move'

type AgentTaskGroupActions = Pick<
  UISlice,
  | 'agentTaskGroupsByWorkspace'
  | 'agentTaskGroupLaunchChoiceByWorkspace'
  | 'setAgentTaskGroupLaunchChoice'
  | 'createAgentTaskGroup'
  | 'createAgentTaskGroupWhenSaved'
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
  /** Each workspace's latest edit; only its refusal may replace the copy kept on this device. */
  const latestEditByWorkspace = new Map<string, number>()
  let nextEditId = 0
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
  ): boolean => {
    const map = get().agentTaskGroupsByWorkspace
    if (
      next &&
      !(workspaceKey in map) &&
      Object.keys(map).length >= MAX_AGENT_TASK_GROUP_WORKSPACES
    ) {
      // Normalization would drop this entry on the next load, so say so instead of keeping it.
      showSaveRefused()
      return false
    }
    setOnThisDevice(workspaceKey, next)
    return true
  }

  /**
   * Saves the workspace's whole set with its host. Null when the update changed nothing; otherwise
   * settles true once the host or this device keeps the change, false when neither does.
   */
  const apply = (
    workspaceKey: string,
    update: (state: AgentTaskGroupsByWorkspace) => AgentTaskGroupsByWorkspace
  ): Promise<boolean> | null => {
    const move = agentTaskGroupMoveInFlight(workspaceKey)
    if (move) {
      // Why: the move sends this device's older set; an edit sent alongside it could land first and
      // be replaced. Waiting lets the edit start from what the host holds once the move settles.
      // Unchanged once the move settles means the update was refused, as on the path below.
      return move.then(() => apply(workspaceKey, update) ?? false)
    }
    const state = get()
    const worktreeId = getWorktreeIdFromHostIdentity(workspaceKey)
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
    const hostRow = agentTaskGroupHostRow(state, worktreeId, executionHostId)
    // While writes are pending, the newest set sent or queued holds edits a refetched row may lack.
    const pendingSet = hostRow ? pendingAgentTaskGroups(workspaceKey) : undefined
    const current = pendingSet
      ? (pendingSet.groups ?? undefined)
      : selectWorkspaceAgentTaskGroups(state, worktreeId, executionHostId)
    // Groups kept on this device are checked against all of them, so the workspace cap holds.
    const before: AgentTaskGroupsByWorkspace = !hostRow
      ? state.agentTaskGroupsByWorkspace
      : current
        ? { [workspaceKey]: current }
        : {}
    // Pure updates return the same map for no-ops, so unchanged state never schedules a write.
    const after = update(before)
    if (after === before) {
      return null
    }
    const next = after[workspaceKey] ?? null
    const editId = ++nextEditId
    latestEditByWorkspace.set(workspaceKey, editId)
    if (!hostRow) {
      setOnThisDevice(workspaceKey, next)
      return Promise.resolve(true)
    }
    // Why: the meta update writes the row at once and a refusal's refetch can land late, so the row
    // may show an optimistic set. Read it only before any write here; after that, writes answer it.
    const pending = pendingHostWrites.get(workspaceKey) ?? 0
    if (agentTaskGroupHostAnsweredMove(workspaceKey)) {
      // The host answered this device's move with its set, so it keeps groups, whatever an
      // earlier refusal recorded here.
      hostConfirmedKeepsGroups.set(workspaceKey, true)
    } else if (pending === 0 && !hostConfirmedKeepsGroups.has(workspaceKey)) {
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
    return writeAgentTaskGroupsToHost({ getState: get, setState: set }, workspaceKey, next).then(
      (result) => {
        settleWrite()
        if (result.ok) {
          // The host's copy now stands for this device's.
          hostConfirmedKeepsGroups.set(workspaceKey, true)
          setOnThisDevice(workspaceKey, null)
          return true
        }
        if (hostConfirmedKeepsGroups.get(workspaceKey)) {
          // Why: the sidebar shows the host's groups, so a device copy of a refused edit would stay hidden.
          // Edits queued together share one answer, so only the latest says so.
          if (latestEditByWorkspace.get(workspaceKey) === editId) {
            showSaveRefused()
          }
          return false
        }
        // A host too old to keep groups leaves them on this device, unless a newer edit superseded this one.
        return (
          latestEditByWorkspace.get(workspaceKey) === editId &&
          keepRefusedOnThisDevice(workspaceKey, next)
        )
      },
      () => {
        settleWrite()
        return false
      }
    )
  }
  const createGroup = (
    workspaceKey: string,
    name: string,
    folderPath: string | null | undefined
  ): { id: string; saved: Promise<boolean> } | null => {
    const id = createNonSecureContextUuid()
    const saved = apply(workspaceKey, (state) =>
      createAgentTaskGroup(state, workspaceKey, { id, name, createdAt: Date.now(), folderPath })
    )
    return saved ? { id, saved } : null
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
    createAgentTaskGroup: (workspaceKey, name, folderPath) =>
      createGroup(workspaceKey, name, folderPath)?.id ?? null,
    createAgentTaskGroupWhenSaved: async (workspaceKey, name, folderPath) => {
      const created = createGroup(workspaceKey, name, folderPath)
      return created && (await created.saved) ? created.id : null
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
