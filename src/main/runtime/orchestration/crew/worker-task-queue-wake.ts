import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../db/orchestration-db'
import { sessionIdFromStructuredWorkerIncarnation } from '../terminal-authority/structured-sessions/structured-worker-incarnation'

/** A chat's open task holds its queued agent switch, and closing that task writes nothing to the chat. */
export function wakeQueueHeldByWorkerTask(
  getDb: () => OrchestrationDb | null,
  dispatchId: string | null,
  deletedWorkerSessionId?: string | null
): void {
  if (dispatchId === null) {
    return
  }
  // The notice fires inside the write; the answer is read once it commits.
  queueMicrotask(() => {
    try {
      const workerSessionId =
        deletedWorkerSessionId ??
        sessionIdFromStructuredWorkerIncarnation(
          getDb()?.dispatches.getDispatchContextById(dispatchId)?.process_incarnation
        )
      const store = workerSessionId ? readAgentSessionRecordStore() : null
      const chat = store && workerSessionId ? lineageLiveSession(store, workerSessionId) : null
      if (chat) {
        getStructuredAgentSessionHost()?.queued.onWorkerTaskChanged(chat.sessionId)
      }
    } catch (error) {
      console.warn('[orchestration] waking a queue held by a worker task failed', error)
    }
  })
}
