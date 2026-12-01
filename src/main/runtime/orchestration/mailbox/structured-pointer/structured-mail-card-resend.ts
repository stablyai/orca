/** Resends earlier structured mail cards and routes item-scoped mail cards with fallback. */
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type * as mailCustody from '../structured-mail/structured-mail-custody'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import { withItemReads } from './structured-mail-report-items'
import {
  admitStructuredMailCard,
  type StructuredMailAdmitStep,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'

/** Try routing a single message to an item-scoped session; returns null if it stays on `target`,
 *  or the admission step after attempting the routed session (with immediate fallback on refusal). */
export async function tryAdmitRoutedMailCard<TWaiter extends OrchestrationMessageWaiter>(
  ctx: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  head: MessageRow,
  senderSnapshot: SenderSnapshotResolver,
  fallback: (members: MessageRow[]) => Promise<StructuredMailAdmitStep>
): Promise<StructuredMailAdmitStep | null> {
  if (!ctx.deps.routeTarget) {
    return null
  }
  const routed = await ctx.deps
    .routeTarget({ db, mailboxHandle, defaultTarget: target, message: head })
    .catch(() => null)
  if (!routed || !routed.routed || routed.target.sessionId === target.sessionId) {
    return null
  }
  ctx.parkAdditional?.(mailboxHandle, routed.target.sessionId)
  let admitted = false
  let step: StructuredMailAdmitStep
  try {
    step = await admitStructuredMailCard(
      ctx,
      db,
      mailboxHandle,
      routed.target,
      [head],
      senderSnapshot,
      target.sessionId,
      (operationId, members) => {
        admitted = true
        routed.onAdmitted?.(operationId, members)
      }
    )
  } finally {
    routed.onSettled?.(admitted)
  }
  if (step === 'park') {
    return fallback([head])
  }
  return step
}

/** Earlier cards made again, each as one card, oldest first by their messages' sequence. */
export async function resendStructuredMailCards<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  resend: readonly mailCustody.StructuredMailResend[],
  senderSnapshot: SenderSnapshotResolver,
  outstanding?: Set<string>
): Promise<StructuredMailAdmitStep> {
  const ctx = withItemReads(base)
  const mine = resend.filter(
    (again) =>
      again.row.session_id === target.sessionId ||
      again.row.delegated_from_session_id === target.sessionId
  )
  const sequences = new Map<string, number>()
  for (let at = 0; at < mine.length; at += 256) {
    const ids = mine.slice(at, at + 256).map(({ row }) => row.message_id)
    for (const row of db.db
      .prepare(`SELECT id, sequence FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids)) {
      sequences.set(String(row.id), Number(row.sequence))
    }
  }
  const cards = new Map<
    string,
    {
      first: number
      sessionId: string
      delegatedFrom: string | null
      rows: mailCustody.StructuredMailResend[]
    }
  >()
  for (const again of mine) {
    const sequence = sequences.get(again.row.message_id) ?? Number.MAX_SAFE_INTEGER
    const key = `${again.row.session_id}\0${again.row.operation_id}`
    const card = cards.get(key) ?? {
      first: sequence,
      sessionId: again.row.session_id,
      delegatedFrom: again.row.delegated_from_session_id ?? null,
      rows: []
    }
    card.first = Math.min(card.first, sequence)
    card.rows.push(again)
    cards.set(key, card)
  }
  for (const card of [...cards.values()].toSorted((a, b) => a.first - b.first)) {
    const delegated = card.sessionId !== target.sessionId
    const cardTarget = delegated
      ? { sessionId: card.sessionId, dispatchId: target.dispatchId }
      : target
    const step = await admitStructuredMailCard(
      ctx,
      db,
      mailboxHandle,
      cardTarget,
      card.rows,
      senderSnapshot,
      card.delegatedFrom
    )
    if (step === 'park') {
      if (delegated) {
        // Delegated session is gone or refused: release its rows and let this pass re-select them.
        for (const again of card.rows) {
          if (db.releaseStructuredMailSend(again.row)) {
            outstanding?.delete(again.row.message_id)
          }
        }
        continue
      }
      return 'park'
    }
  }
  return 'next'
}
