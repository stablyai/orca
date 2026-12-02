import type { AppState } from '@/store/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

type WriteResult = Awaited<ReturnType<AppState['updateWorktreeMeta']>>

type WorkspaceWrites = {
  inFlight: number
  /** The most recently sent write; -1 once that write failed, so nothing re-sends it. */
  latest: number
  latestGroups: WorkspaceAgentTaskGroups | null
}

const writesByWorkspace = new Map<string, WorkspaceWrites>()
let nextWriteId = 0

/**
 * Saves one workspace's whole task group set with its host; the meta update shows it at once.
 * Why: a remote host stores each write when it finishes resolving, not in the order it was sent,
 * so an earlier write can land after a later one. When the last write to settle is not the most
 * recently sent one, the most recent set is sent again, so the host ends on it.
 */
export async function writeAgentTaskGroupsToHost(
  getState: () => AppState,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups | null
): Promise<WriteResult> {
  const id = ++nextWriteId
  const writes = writesByWorkspace.get(workspaceKey) ?? {
    inFlight: 0,
    latest: id,
    latestGroups: groups
  }
  writes.inFlight += 1
  writes.latest = id
  writes.latestGroups = groups
  writesByWorkspace.set(workspaceKey, writes)
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceKey)
  let result: WriteResult
  try {
    result = await getState().updateWorktreeMeta(
      getWorktreeIdFromHostIdentity(workspaceKey),
      { agentTaskGroups: groups },
      executionHostId ? { executionHostId } : undefined
    )
  } catch (error) {
    settle(workspaceKey, writes, id, false)
    throw error
  }
  const resend = settle(workspaceKey, writes, id, result.ok)
  return resend ? writeAgentTaskGroupsToHost(getState, workspaceKey, writes.latestGroups) : result
}

/** Records a settled write; true when the host may now hold an older set than the latest sent. */
function settle(workspaceKey: string, writes: WorkspaceWrites, id: number, ok: boolean): boolean {
  writes.inFlight -= 1
  if (!ok && writes.latest === id) {
    writes.latest = -1
  }
  if (writes.inFlight > 0) {
    return false
  }
  writesByWorkspace.delete(workspaceKey)
  return ok && writes.latest !== id && writes.latest !== -1
}
