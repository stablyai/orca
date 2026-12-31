import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { buildOrchestrationTaskDisplayMetadata } from '#shared/orchestration/orchestration-task-display'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { sleep } from '#shared/timers/sleep'
import { archiveCodexThreadSoon } from '../../../../../codex/history/archive/codex-thread-archive'
import { nameCodexThread } from '../../../../../codex/history/archive/codex-thread-name'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { readWorkerResumeSession } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { WorkerTerminalResourceRow } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  readStructuredAgentSessionRecord,
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'

/** The Codex thread this worker runs on this machine; null for other agents, SSH and WSL. */
function localCodexThread(db: OrchestrationDb, resource: WorkerTerminalResourceRow): string | null {
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    const identity = resolveStructuredWorkerIdentity(resource.terminal_handle, db)
    const session = identity ? structuredWorkerSession(identity) : null
    const record =
      session?.kind === 'here' ? readStructuredAgentSessionRecord(session.sessionId) : null
    return record?.provider === 'codex' && isNativeLocalLocation(record.location)
      ? (agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId ?? null)
      : null
  }
  const session = readWorkerResumeSession(resource)
  const transcriptPath = session?.providerSession.transcriptPath
  // A Windows host sees a WSL agent's rollout as a guest or UNC path.
  const inWsl =
    process.platform === 'win32' &&
    (!transcriptPath || transcriptPath.startsWith('/') || isWslUncPath(transcriptPath))
  return session?.agent === 'codex' && session.captureHostId === LOCAL_EXECUTION_HOST_ID && !inWsl
    ? session.providerSession.id
    : null
}

/** Archives a released worker's Codex thread. A terminal the user brought is not Orca's to hide. */
export function archiveFinishedCodexWorker(
  db: OrchestrationDb,
  before: Pick<WorkerTerminalResourceRow, 'id' | 'ownership_state'> | undefined
): void {
  try {
    const released = before && db.workerTerminals.getWorkerTerminalResource(before.id)
    if (before?.ownership_state !== 'owned' || released?.release_state !== 'released') {
      return
    }
    const threadId = localCodexThread(db, released)
    if (threadId) {
      archiveCodexThreadSoon(threadId)
    }
  } catch (error) {
    console.warn('[orchestration] archiving a finished Codex worker failed', before?.id, error)
  }
}

// A chat's thread exists only once its agent has started, which a slow start leaves behind the send.
const CHAT_THREAD_WAITS_MS = [0, 5_000, 20_000, 60_000] as const

/** Names a chat worker's thread; nothing announces it, as a terminal's hooks do. */
export async function nameStartedCodexChatWorker(
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  try {
    for (const wait of CHAT_THREAD_WAITS_MS) {
      await sleep(wait)
      if (nameCodexWorkerThread(db, dispatchId)) {
        return
      }
    }
  } catch (error) {
    console.warn('[orchestration] naming a Codex chat worker failed', dispatchId, error)
  }
}

/** Shows a running worker's Codex thread under its task's title instead of the brief's first line. */
export function nameCodexWorkerThread(db: OrchestrationDb, dispatchId: string): boolean {
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const threadId = resource?.ownership_state === 'owned' ? localCodexThread(db, resource) : null
  const taskId = threadId && db.dispatches.getDispatchContextById(dispatchId)?.task_id
  const task = taskId ? db.tasks.getTask(taskId) : undefined
  if (threadId && task) {
    const { taskTitle } = buildOrchestrationTaskDisplayMetadata({
      spec: task.spec,
      taskTitle: task.task_title,
      displayName: task.display_name
    })
    if (taskTitle) {
      void nameCodexThread(threadId, taskTitle)
    }
  }
  return threadId !== null
}
