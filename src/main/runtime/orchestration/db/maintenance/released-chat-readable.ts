import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { structuredWorkerSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerIdentityFromRow } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import type { OrchestrationDb } from '../orchestration-db'

/** Whether a released chat worker's reference read would find its chat on this host. */
export function isReleasedChatReadable(db: OrchestrationDb, dispatchId: string): boolean {
  const handle =
    db.workerDispatches.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    db.dispatches.getDispatchContextById(dispatchId)?.assignee_handle
  const row =
    handle && isStructuredWorkerHandle(handle)
      ? db.workerTerminals.getWorkerTerminalResourceByHandle(handle)
      : null
  // From the row, not the identity registry: released workers must stay unregistered.
  const identity = row ? structuredWorkerIdentityFromRow(row) : null
  return identity !== null && structuredWorkerSession(identity).kind === 'here'
}
