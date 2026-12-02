import type { AppState } from '@/store/types'
import type { WorkspaceAgentTaskGroups } from '../../../../../shared/agent-task-groups/agent-task-groups'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'

type WriteResult = Awaited<ReturnType<AppState['updateWorktreeMeta']>>

type WorkspaceWrites = {
  inFlight: number
  /** The most recently sent write. */
  latest: number
  latestGroups: WorkspaceAgentTaskGroups | null
  /** Set once the most recent write failed; its caller already has that answer. */
  latestFailed: boolean
  /**
   * Settles once every write here has: with the host's answer to the latest set sent again, or
   * null when nothing was sent again because the host already ended on the latest set or refused it.
   */
  done: Promise<WriteResult | null>
  finish: (result: Promise<WriteResult | null>) => void
}

const writesByWorkspace = new Map<string, WorkspaceWrites>()
let nextWriteId = 0

function openWrites(id: number, groups: WorkspaceAgentTaskGroups | null): WorkspaceWrites {
  let finish: WorkspaceWrites['finish'] = () => {}
  const done = new Promise<WriteResult | null>((resolve) => {
    finish = resolve
  })
  return { inFlight: 0, latest: id, latestGroups: groups, latestFailed: false, done, finish }
}

/**
 * Saves one workspace's whole task group set with its host; the meta update shows it at once.
 * Why: a remote host stores each write when it finishes resolving, not in the order it was sent,
 * so an earlier write can land after a later one. When the last write to settle is not the most
 * recently sent one, the most recent set is sent again, so the host ends on it. The caller of the
 * most recent set is answered only once that is known, so a failed resend reaches it as a refusal
 * instead of leaving the host on the older set unnoticed.
 */
export async function writeAgentTaskGroupsToHost(
  getState: () => AppState,
  workspaceKey: string,
  groups: WorkspaceAgentTaskGroups | null
): Promise<WriteResult> {
  const id = ++nextWriteId
  const writes = writesByWorkspace.get(workspaceKey) ?? openWrites(id, groups)
  writes.inFlight += 1
  writes.latest = id
  writes.latestGroups = groups
  writes.latestFailed = false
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
    settle(getState, workspaceKey, writes, id, false)
    throw error
  }
  settle(getState, workspaceKey, writes, id, result.ok)
  if (!result.ok || writes.latest !== id) {
    // A refused set is never sent again, and a superseded one leaves the answer to the newer caller.
    return result
  }
  const resent = await writes.done
  return writes.latest === id && resent ? resent : result
}

/** Records a settled write, and sends the latest set again when the host may hold an older one. */
function settle(
  getState: () => AppState,
  workspaceKey: string,
  writes: WorkspaceWrites,
  id: number,
  ok: boolean
): void {
  writes.inFlight -= 1
  if (!ok && writes.latest === id) {
    writes.latestFailed = true
  }
  if (writes.inFlight > 0) {
    return
  }
  writesByWorkspace.delete(workspaceKey)
  if (ok && writes.latest !== id && !writes.latestFailed) {
    writes.finish(
      writeAgentTaskGroupsToHost(getState, workspaceKey, writes.latestGroups).catch(
        (error: unknown): WriteResult => ({
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        })
      )
    )
    return
  }
  writes.finish(Promise.resolve(null))
}
