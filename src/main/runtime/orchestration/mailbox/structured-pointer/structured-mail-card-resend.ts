/** Re-admit earlier structured mail cards in the order their mail is queued. */

import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  compareMailQueuePosition,
  type MailQueuePosition
} from '../../db/messages/message-priority-order'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type * as mailCustody from '../structured-mail/structured-mail-custody'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import { withItemReads } from './structured-mail-report-items'
import type { StructuredMailAdmissionCache } from './structured-mail-admission-cache'
import {
  admitStructuredMailCard,
  type StructuredMailAdmitStep,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'

const UNKNOWN_POSITION: MailQueuePosition = {
  priority: 'normal',
  sequence: Number.MAX_SAFE_INTEGER
}

/** Earlier cards made again, each as one card, ordered by its first message in the queue. */
export async function resendStructuredMailCards<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  resend: readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver
): Promise<StructuredMailAdmitStep> {
  const ctx = withItemReads(base)
  const admissionCache: StructuredMailAdmissionCache = { provenance: new Map() }
  const mine = resend.filter((again) => again.row.session_id === target.sessionId)
  // Only the queue positions, to order the cards; each card reads its own messages when it is made.
  const positions = new Map<string, MailQueuePosition>()
  for (let at = 0; at < mine.length; at += 256) {
    const ids = mine.slice(at, at + 256).map(({ row }) => row.message_id)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selects exactly the id and the MailQueuePosition columns.
    const rows = db.db
      .prepare(
        `SELECT id, priority, sequence FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`
      )
      .all(...ids) as (MailQueuePosition & { id: string })[]
    for (const row of rows) {
      positions.set(row.id, row)
    }
  }
  const cards = new Map<
    string,
    { first: MailQueuePosition; rows: mailCustody.StructuredMailResend[] }
  >()
  for (const again of mine) {
    const position = positions.get(again.row.message_id) ?? UNKNOWN_POSITION
    const card = cards.get(again.row.operation_id) ?? { first: position, rows: [] }
    if (compareMailQueuePosition(position, card.first) < 0) {
      card.first = position
    }
    card.rows.push(again)
    cards.set(again.row.operation_id, card)
  }
  // A retry wave probes with its first card; the rest wait for what that one becomes.
  let probed = false
  for (const card of [...cards.values()].toSorted((a, b) =>
    compareMailQueuePosition(a.first, b.first)
  )) {
    const probe = card.rows.some((again) => again.probe)
    // Later cards, probes or not, wait behind the one probe, in order.
    if (probe && probed) {
      break
    }
    probed ||= probe
    if (
      (await admitStructuredMailCard(
        ctx,
        db,
        mailboxHandle,
        target,
        card.rows,
        senderSnapshot,
        admissionCache
      )) === 'park'
    ) {
      return 'park'
    }
  }
  return probed ? (base.recheck?.(mailboxHandle) ?? 'park') : 'next'
}
