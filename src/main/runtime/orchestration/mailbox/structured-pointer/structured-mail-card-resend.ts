/** Re-admit earlier structured mail cards in oldest-first sequence order. */

import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type * as mailCustody from '../structured-mail/structured-mail-custody'
import type {
  StructuredMailProvenanceCache,
  StructuredMailSourceResult
} from '../structured-mail/structured-mail-source'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import { withItemReads } from './structured-mail-report-items'
import {
  admitStructuredMailCard,
  type StructuredMailAdmitStep,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'

export type StructuredMailAdmissionCache = {
  provenance: StructuredMailProvenanceCache
  split?: {
    sessionId: string
    mailboxHandle: string
    dispatchId: string | null
    fence: number
    sources: Map<string, StructuredMailSourceResult>
  }
}

export function takeSplitSource(
  cache: StructuredMailAdmissionCache,
  sessionId: string,
  mailboxHandle: string,
  dispatchId: string | null,
  fence: number,
  messageId: string
): StructuredMailSourceResult | undefined {
  const split = cache.split
  if (!split) {
    return undefined
  }
  if (
    split.sessionId !== sessionId ||
    split.mailboxHandle !== mailboxHandle ||
    split.dispatchId !== dispatchId ||
    split.fence !== fence
  ) {
    cache.split = undefined
    return undefined
  }
  const source = split.sources.get(messageId)
  split.sources.delete(messageId)
  return source
}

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
  for (const card of [...cards.values()].toSorted((a, b) => a.first - b.first)) {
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
  return 'next'
}
