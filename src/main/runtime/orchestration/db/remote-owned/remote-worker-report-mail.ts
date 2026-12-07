import type { RemoteOwnedWorkerMail } from '../../../../../shared/orchestration/remote-owned-wire'
import { readMessageSenderDispatch } from '../messages/message-sender-dispatch'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import type { RemoteRunLinkRow } from './remote-run-links'

export function applyRemoteVerificationRejection(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  mail: RemoteOwnedWorkerMail,
  existing: MessageRow
): { to: string; type: 'worker_done' } | undefined {
  const to = `run:${link.run_id}`
  if (
    !mail.dispatchId ||
    existing.to_handle !== to ||
    existing.type !== 'worker_done' ||
    existing.payload === mail.message.payload ||
    readMessageSenderDispatch(db, existing.id)?.dispatchId !== mail.dispatchId
  ) {
    return undefined
  }

  // A pull can already hold the older version. Reopen the same mail when its rejection arrives.
  db.db
    .prepare(`UPDATE messages SET subject = ?, body = ?, payload = ?, priority = ?,
       read = 0, delivered_at = NULL WHERE id = ?`)
    .run(
      mail.message.subject,
      mail.message.body,
      mail.message.payload,
      mail.message.priority,
      mail.id
    )
  db.db
    .prepare(`UPDATE remote_dispatches SET last_report = (
      SELECT m.subject FROM messages m
      JOIN message_dispatch_provenance p ON m.id = p.message_id
      WHERE p.dispatch_id = ? AND m.to_handle = ? AND m.type = 'worker_done'
        AND CASE WHEN json_valid(m.payload)
          THEN json_extract(m.payload, '$._orcaLifecycleRejection.code') IS NULL ELSE 1 END
      ORDER BY m.sequence DESC LIMIT 1
    ) WHERE dispatch_id = ?`)
    .run(mail.dispatchId, to, mail.dispatchId)
  return { to, type: 'worker_done' }
}
