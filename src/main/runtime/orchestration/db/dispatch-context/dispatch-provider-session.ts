import { notifyPeerMailQueued } from '../../federation/peer-mail/peer-mail-waiters'
import type { OrchestrationDb } from '../orchestration-db'

export function recordDispatchProviderSession(
  db: OrchestrationDb,
  session: { dispatchId: string; providerSessionId: string }
): void {
  // Only worker-show reads it, so no fleet view re-reads for it.
  db.withoutWorkerStatusNotice(() =>
    db.db
      .prepare('UPDATE dispatch_contexts SET provider_session_id = ? WHERE id = ?')
      .run(session.providerSessionId, session.dispatchId)
  )
  // A peer Run's change is queued home by trigger in this statement.
  notifyPeerMailQueued(db.db)
}
