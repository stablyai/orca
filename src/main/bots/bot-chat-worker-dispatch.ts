// The Dispatch a chat runs as a worker for, settled or not: the owner may keep talking to a worker
// after it reported.
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { resolveStructuredWorkerIdentityForSession } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'

/** The newest Dispatch this chat was the worker of; null when it never was one. */
export function chatWorkerLatestDispatchId(db: OrchestrationDb, sessionId: string): string | null {
  if (!db.hasAnyDispatchContexts()) {
    return null
  }
  // A `/clear` successor keeps its root's address, so the Dispatch names the root.
  const byAddress = isOrcaSessionId(sessionId)
    ? db.getLatestDispatchForTerminal(formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId)))
    : undefined
  if (byAddress) {
    return byAddress.id
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  return worker
    ? (db.getLatestDispatchForTerminal(worker.handle, worker.paneKey)?.id ?? null)
    : null
}
