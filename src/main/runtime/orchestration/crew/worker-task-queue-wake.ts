import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../db/orchestration-db'
import { sessionIdFromStructuredWorkerIncarnation } from '../terminal-authority/structured-sessions/structured-worker-incarnation'

/** A chat's open task holds its implicit queued agent switch, and closing that task writes nothing to the chat. */
export function createWorkerTaskQueueWake(
  getDb: () => OrchestrationDb | null
): (dispatchId: string | null, deletedWorkerSessionId?: string | null) => void {
  // One write can notify a Dispatch several times, and only some deletions name its worker.
  const changed = new Map<string, string | null>()

  const wake = (dispatchId: string, deletedWorkerSessionId: string | null): void => {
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
  }

  return (dispatchId, deletedWorkerSessionId) => {
    if (dispatchId === null) {
      return
    }
    if (changed.size === 0) {
      // The notice fires inside the write; the answer is read once it commits.
      queueMicrotask(() => {
        const written = [...changed]
        changed.clear()
        for (const [id, workerSessionId] of written) {
          try {
            wake(id, workerSessionId)
          } catch (error) {
            console.warn('[orchestration] waking a queue held by a worker task failed', error)
          }
        }
      })
    }
    changed.set(dispatchId, deletedWorkerSessionId ?? changed.get(dispatchId) ?? null)
  }
}
