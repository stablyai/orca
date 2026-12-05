import type { AppState } from '@/store/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { buildWorktreeMetaStateUpdate } from '../worktrees/metadata/worktree-meta-state-update'

type WriteResult = Awaited<ReturnType<AppState['updateWorktreeMeta']>>

export type AgentTaskGroupWriteStore = {
  getState: () => AppState
  setState: (update: (state: AppState) => Partial<AppState> | AppState) => void
}

/** The set waiting for the write in flight to settle, and every caller it now answers. */
type QueuedWrite = {
  groups: WorkspaceAgentTaskGroups | null
  answer: ((result: WriteResult) => void)[]
}

type WorkspaceWrites = {
  queued: QueuedWrite | null
  /** The newest set sent or queued; it holds every edit this device made since writes began. */
  newest: WorkspaceAgentTaskGroups | null
}

/** Each workspace with a write in flight, and the newest set queued behind it. */
const writesByWorkspace = new Map<string, WorkspaceWrites>()

/** `performance.now()` when the host last confirmed saving each workspace's groups. */
const lastSavedAt = new Map<string, number>()

/**
 * Notes that the workspace's host has just confirmed saving a set (an edit's write or the move).
 * Why: a listing that began before this may have read the host's older set, even when the write
 * was sent before the listing began, since the host commits a write only by the time it answers.
 */
export function noteAgentTaskGroupsSavedOnHost(workspaceKey: string): void {
  lastSavedAt.set(workspaceKey, performance.now())
}

/** When the workspace's host last confirmed saving its groups, if it has since this app started. */
export function agentTaskGroupsSavedOnHostAt(workspaceKey: string): number | undefined {
  return lastSavedAt.get(workspaceKey)
}

/** Whether an edit's write to this workspace's host has not settled yet. */
export function agentTaskGroupWriteInFlight(workspaceKey: string): boolean {
  return writesByWorkspace.has(workspaceKey)
}

/**
 * The newest set this device has sent or queued while any write to the workspace is pending.
 * Why: a refused write's refetch can reset the row to the host's older set while a newer one waits,
 * so an edit made then must build on this set, not the row, or its write would drop the queued edit.
 */
export function pendingAgentTaskGroups(
  workspaceKey: string
): { groups: WorkspaceAgentTaskGroups | null } | undefined {
  const writes = writesByWorkspace.get(workspaceKey)
  return writes ? { groups: writes.newest } : undefined
}

/**
 * Saves one workspace's whole task group set with its host; the row shows it at once.
 * Why: a remote host stores each write when it finishes resolving, not in the order it was sent,
 * so two writes in flight together can land in either order and leave the host on the older set.
 * Writes to one workspace are therefore sent one at a time. A set made while one is in flight
 * waits for it, and only the newest of those is sent, since each set holds every earlier edit.
 * Every caller is answered by the write that carried its set or a newer one, so success always
 * means the host holds the set the caller made or a later one.
 */
export function writeAgentTaskGroupsToHost(
  store: AgentTaskGroupWriteStore,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups | null
): Promise<WriteResult> {
  const writes = writesByWorkspace.get(workspaceKey)
  if (!writes) {
    const fresh: WorkspaceWrites = { queued: null, newest: groups }
    writesByWorkspace.set(workspaceKey, fresh)
    return sendInTurn(store, workspaceKey, fresh, groups)
  }
  writes.newest = groups
  showOnRow(store, workspaceKey, groups)
  return new Promise<WriteResult>((resolve) => {
    const answer = [...(writes.queued?.answer ?? []), resolve]
    writes.queued = { groups, answer }
  })
}

async function sendInTurn(
  store: AgentTaskGroupWriteStore,
  workspaceKey: string,
  writes: WorkspaceWrites,
  groups: WorkspaceAgentTaskGroups | null
): Promise<WriteResult> {
  const result = await send(store, workspaceKey, groups)
  const next = writes.queued
  writes.queued = null
  if (!next) {
    writesByWorkspace.delete(workspaceKey)
    return result
  }
  // Sent only after this write settled, so the host stores it after this one.
  void sendInTurn(store, workspaceKey, writes, next.groups).then((nextResult) => {
    for (const answer of next.answer) {
      answer(nextResult)
    }
  })
  return result
}

async function send(
  store: AgentTaskGroupWriteStore,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups | null
): Promise<WriteResult> {
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
  try {
    const result = await store
      .getState()
      .updateWorktreeMeta(
        getWorktreeIdFromHostIdentity(workspaceKey),
        { agentTaskGroups: groups },
        executionHostId ? { executionHostId } : undefined
      )
    if (result.ok) {
      noteAgentTaskGroupsSavedOnHost(workspaceKey)
    }
    return result
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Shows a queued set on the row now; its send applies the same set again when it goes out. */
function showOnRow(
  store: AgentTaskGroupWriteStore,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups | null
): void {
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
  store.setState((s) =>
    buildWorktreeMetaStateUpdate(s, {
      worktreeId: getWorktreeIdFromHostIdentity(workspaceKey),
      updates: { agentTaskGroups: groups },
      executionHostId
    })
  )
}
