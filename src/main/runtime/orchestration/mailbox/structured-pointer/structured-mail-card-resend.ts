/** Re-admit earlier structured mail cards in oldest-first sequence order. */

import type { OrchestrationDb } from '../../db/orchestration-db'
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

/** Earlier cards made again, each as one card, oldest first by their messages' sequence. */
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
  // Only the sequences, to order the cards; each card reads its own messages when it is made.
  const sequences = new Map<string, number>()
  for (let at = 0; at < mine.length; at += 256) {
    const ids = mine.slice(at, at + 256).map(({ row }) => row.message_id)
    for (const row of db.db
      .prepare(`SELECT id, sequence FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids)) {
      sequences.set(String(row.id), Number(row.sequence))
    }
  }
  const cards = new Map<string, { first: number; rows: mailCustody.StructuredMailResend[] }>()
  for (const again of mine) {
    const sequence = sequences.get(again.row.message_id) ?? Number.MAX_SAFE_INTEGER
    const card = cards.get(again.row.operation_id) ?? { first: sequence, rows: [] }
    card.first = Math.min(card.first, sequence)
    card.rows.push(again)
    cards.set(again.row.operation_id, card)
  }
  // A retry wave probes with its oldest card; the rest wait for what that one becomes.
  let probed = false
  for (const card of [...cards.values()].toSorted((a, b) => a.first - b.first)) {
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
