import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { DispatchContextRow } from '../db/orchestration-records'
import { resolveStructuredWorkerIdentityForSession } from '../terminal-authority/structured-sessions/structured-worker-authority'

export type ChatWorkerDispatch = { dispatch: DispatchContextRow; from: string }

export type ActiveOrchestrationCorrelation = {
  runId: string
  taskId: string
  dispatchId: string
}

/** The open Dispatch this session works, as a chat assignee or as a structured worker. */
export function chatWorkerDispatches(sessionId: string, db: OrchestrationDb): ChatWorkerDispatch[] {
  const found: ChatWorkerDispatch[] = []
  if (isOrcaSessionId(sessionId)) {
    // A `/clear` successor keeps its root's address, so the Dispatch names the root.
    const address = formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId))
    const dispatch = db.dispatchLookup.getActiveDispatchForTerminal(address)
    if (dispatch) {
      found.push({ dispatch, from: address })
    }
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const dispatch =
    worker && db.dispatchLookup.getActiveDispatchForTerminal(worker.handle, worker.paneKey)
  if (worker && dispatch && !found.some((entry) => entry.dispatch.id === dispatch.id)) {
    found.push({ dispatch, from: worker.handle })
  }
  return found
}

function toCorrelation(dispatch: DispatchContextRow): ActiveOrchestrationCorrelation {
  return {
    runId: dispatch.run_id,
    taskId: dispatch.task_id,
    dispatchId: dispatch.id
  }
}

/** Active-only orchestration IDs for a terminal pane; never reads settled presentation history. */
export function getActiveTerminalOrchestrationCorrelation(
  db: OrchestrationDb | null,
  handle: string | null | undefined,
  paneKey: string
): ActiveOrchestrationCorrelation | undefined {
  if (!db) {
    return undefined
  }
  const active = handle
    ? db.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey)
    : db.dispatchLookup.getActiveDispatchForPane(paneKey)
  return active ? toCorrelation(active) : undefined
}

/** Active-only orchestration IDs for a structured chat session (handles no-PTY workers and session assignees). */
export function getActiveChatOrchestrationCorrelation(
  db: OrchestrationDb | null,
  sessionId: string
): ActiveOrchestrationCorrelation | undefined {
  if (!db) {
    return undefined
  }
  const active = chatWorkerDispatches(sessionId, db)[0]?.dispatch
  return active ? toCorrelation(active) : undefined
}
