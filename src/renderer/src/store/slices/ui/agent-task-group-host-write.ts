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

/** Each workspace with a write in flight, and the newest set queued behind it. */
const writesByWorkspace = new Map<string, { queued: QueuedWrite | null }>()

/** Whether an edit's write to this workspace's host has not settled yet. */
export function agentTaskGroupWriteInFlight(workspaceKey: string): boolean {
  return writesByWorkspace.has(workspaceKey)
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
    const fresh = { queued: null }
    writesByWorkspace.set(workspaceKey, fresh)
    return sendInTurn(store, workspaceKey, fresh, groups)
  }
  showOnRow(store, workspaceKey, groups)
  return new Promise<WriteResult>((resolve) => {
    const answer = [...(writes.queued?.answer ?? []), resolve]
    writes.queued = { groups, answer }
  })
}

async function sendInTurn(
  store: AgentTaskGroupWriteStore,
  workspaceKey: string,
  writes: { queued: QueuedWrite | null },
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
    return await store
      .getState()
      .updateWorktreeMeta(
        getWorktreeIdFromHostIdentity(workspaceKey),
        { agentTaskGroups: groups },
        executionHostId ? { executionHostId } : undefined
      )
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
