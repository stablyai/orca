import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../orchestration-db'
import {
  currentFencedDispatchRecipient,
  fencedDispatchRecipientKey,
  type FencedDispatchRecipient,
  type LocalDispatchProcess
} from './fenced-dispatch-mail'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'

type ProtectedDelivery = {
  messageId: string
  actor: { issuer: string; subject: string; label: string }
  body: string
}

type LiveProcessReader = () => LocalDispatchProcess | undefined

function requireCurrentRecipientKey(
  db: OrchestrationDb,
  recipient: FencedDispatchRecipient,
  readLiveProcess: LiveProcessReader
): string {
  const live = readLiveProcess()
  const current = live && currentFencedDispatchRecipient(db, recipient, live)
  const key = fencedDispatchRecipientKey(recipient)
  if (!current || fencedDispatchRecipientKey(current) !== key) {
    throw new OrchestrationError('consumer_fenced', 'The selected recipient is no longer current.')
  }
  return key
}

/** Only a verified transport may supply the recipient and live process reader. */
export function offerFencedDispatchMail(
  db: OrchestrationDb,
  recipient: FencedDispatchRecipient,
  readLiveProcess: LiveProcessReader
): ProtectedDelivery[] {
  return runLifecycleWriteTransaction(db.db, 'fenced_dispatch_offer', () => {
    const key = requireCurrentRecipientKey(db, recipient, readLiveProcess)
    const rows = db.db
      .prepare(
        `SELECT f.message_id, f.actor_issuer, f.actor_subject, f.actor_label, f.body
         FROM fenced_dispatch_mail f JOIN messages m ON m.id = f.message_id
         WHERE f.recipient_key = ? AND f.acknowledged_at IS NULL
           AND m.run_id = ? AND m.delivery_contract = 'audit_only'
         ORDER BY m.sequence ASC, f.message_id ASC LIMIT ?`
      )
      .all(key, recipient.runId, ORCHESTRATION_DELIVERY_BATCH_LIMIT)
    const offer = db.db.prepare(
      `UPDATE fenced_dispatch_mail SET offered_at = datetime('now')
       WHERE message_id = ? AND recipient_key = ? AND offered_at IS NULL`
    )
    return rows.map((row) => {
      const { message_id, actor_issuer, actor_subject, actor_label, body } = row
      if (
        typeof message_id !== 'string' ||
        typeof actor_issuer !== 'string' ||
        typeof actor_subject !== 'string' ||
        typeof actor_label !== 'string' ||
        typeof body !== 'string'
      ) {
        throw new Error('Invalid protected delivery row.')
      }
      offer.run(message_id, key)
      return {
        messageId: message_id,
        actor: { issuer: actor_issuer, subject: actor_subject, label: actor_label },
        body
      }
    })
  })
}

/** The daemon typed the mail into the worker's terminal; ack still belongs to the agent. */
export function markFencedDispatchMailHandedToTerminal(
  db: OrchestrationDb,
  messageId: string
): void {
  db.db
    .prepare(
      "UPDATE fenced_dispatch_mail SET offered_at = datetime('now') WHERE message_id = ? AND offered_at IS NULL"
    )
    .run(messageId)
}

export function acknowledgeFencedDispatchMail(
  db: OrchestrationDb,
  recipient: FencedDispatchRecipient,
  messageId: string,
  readLiveProcess: LiveProcessReader
): { messageId: string; duplicate: boolean } {
  return runLifecycleWriteTransaction(db.db, 'fenced_dispatch_ack', () => {
    const key = requireCurrentRecipientKey(db, recipient, readLiveProcess)
    const row = db.db
      .prepare(
        `SELECT f.acknowledged_at
         FROM fenced_dispatch_mail f JOIN messages m ON m.id = f.message_id
         WHERE f.message_id = ? AND f.recipient_key = ? AND f.offered_at IS NOT NULL
           AND m.run_id = ? AND m.delivery_contract = 'audit_only'`
      )
      .get(messageId, key, recipient.runId)
    if (!row) {
      throw new OrchestrationError('stale_delivery', 'No outstanding protected delivery.')
    }
    if (row.acknowledged_at !== null) {
      return { messageId, duplicate: true }
    }
    db.db
      .prepare(
        "UPDATE fenced_dispatch_mail SET acknowledged_at = datetime('now') WHERE message_id = ?"
      )
      .run(messageId)
    return { messageId, duplicate: false }
  })
}
