import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { StructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import type {
  JournalMailObservation,
  StructuredSendAnswer
} from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import { structuredMailCardIdOf } from '../structured-pointer/structured-pointer-operation-id'
import {
  observeStructuredMailAttempt,
  settleStructuredMailAttempt,
  type StructuredMailResend
} from './structured-mail-custody'

/** Settle what became of earlier sends: the ids still in a chat's hands, and sends to make again.
 *  The chat's host answers what each became; this only stamps it, each retirement guarded by its
 *  attempt, so an old answer never ends a newer send. */
export async function settleStructuredMailSends(input: {
  db: OrchestrationDb
  mailboxHandle: string
  host: Pick<StructuredMailboxPointerHost, 'observe' | 'observeMail' | 'withdraw' | 'wakeQueue'>
  cliCommand: OrchestrationCliCommand
  owed: (sessionId: string, messageIds: readonly string[]) => QueuedMessageOwed
  repoint?: (row: StructuredMailSendRow) => boolean
  /** Whether a send the chat still holds as waiting is overdue, so in doubt; and, after the settle,
   *  the sends still waiting. */
  overdue?: {
    check: (row: StructuredMailSendRow, epoch: string) => Promise<boolean>
    waiting: (rows: readonly StructuredMailSendRow[]) => void
  }
  /** Bounded backoff retries for transiently rejected sends that never reached the agent. */
  retryRejected?: {
    /** The owner's final start failures; true when they hold its mail. */
    final?: (rows: readonly StructuredMailSendRow[]) => boolean
    /** A final failure a running agent released, probed like a transient one. */
    released?: (row: StructuredMailSendRow) => boolean
    due: (row: StructuredMailSendRow) => boolean
    accepted?: () => void
    rejected: (rows: readonly StructuredMailSendRow[]) => void
  }
}): Promise<StructuredMailSettlement> {
  const { db, mailboxHandle, host } = input
  const outstanding = new Set<string>()
  const resend: StructuredMailResend[] = []
  // Once per chat after the pass, however many of its cards the queue may now hand over.
  const wake = new Set<string>()
  const retryableRejected: StructuredMailSendRow[] = []
  let released = false
  let observedAccepted = false
  // A card's rows settle together, against one observation taken after any withdrawal.
  const cards = new Map<string, StructuredMailSendRow[]>()
  for (const row of db.structuredMailSends.getStructuredMailSends(mailboxHandle)) {
    const key = `${row.session_id}\0${row.operation_id}`
    const card = cards.get(key)
    if (card) {
      card.push(row)
    } else {
      cards.set(key, [row])
    }
  }
  const observed = new Map<string, JournalMailObservation>()
  for (const [key, rows] of cards) {
    observed.set(key, await observeStructuredMailAttempt(host, rows[0]!))
  }
  await joinAdmittedCards(db, host, cards, observed)
  for (const [key, rows] of cards) {
    const first = rows[0]
    let observation = observed.get(key)
    if (!first || !observation) {
      continue
    }
    // Only a handoff the chat already made can be stuck: a card it still queues waits its turn.
    if (
      observation.state.kind === 'waiting' &&
      observation.state.handingOver === true &&
      isCurrentAttempt(db, first) &&
      (await input.overdue?.check(first, observation.epoch))
    ) {
      observation = { ...observation, state: { kind: 'unknown' } }
    }
    // A stopped peer vetoes its row. A partial check claim is stale only across the whole card.
    if (
      observation.state.kind === 'waiting' &&
      (rows.some((row) => input.owed(row.session_id, [row.message_id]) === 'stale') ||
        (rows.length > 1 &&
          input.owed(
            first.session_id,
            rows.map((row) => row.message_id)
          ) === 'stale'))
    ) {
      await host.withdraw(first.session_id, first.operation_id)
      observation = await observeStructuredMailAttempt(host, first)
    }
    observed.set(key, observation)
    if (observation.state.kind === 'accepted') {
      observedAccepted = true
    }
  }
  if (observedAccepted) {
    input.retryRejected?.accepted?.()
  }
  const owedRows = new Map<StructuredMailSendRow, QueuedMessageOwed>()
  const owedOf = (row: StructuredMailSendRow) => {
    const owed = owedRows.get(row) ?? input.owed(row.session_id, [row.message_id])
    owedRows.set(row, owed)
    return owed
  }
  // Still owed and unrecovered: a transient failure, a start that cannot succeed, or one of those
  // a running agent released.
  const unsettledRejection = (row: StructuredMailSendRow, state: StructuredSendAnswer) =>
    state.kind === 'rejected' &&
    !state.cancelled &&
    !state.recovered &&
    state.retryable !== undefined &&
    isCurrentAttempt(db, row) &&
    owedOf(row) === 'owed'
      ? state.retryable
        ? 'transient'
        : input.retryRejected?.released?.(row)
          ? 'released'
          : 'final'
      : undefined
  const rejections = new Map<StructuredMailSendRow, ReturnType<typeof unsettledRejection>>()
  for (const [key, rows] of cards) {
    const state = observed.get(key)?.state
    rows.forEach((row) => rejections.set(row, state && unsettledRejection(row, state)))
  }
  const held =
    input.retryRejected?.final?.(
      [...rejections].flatMap(([row, kind]) => (kind === 'final' ? [row] : []))
    ) === true
  // A released failure probes now, ahead of any transient wave.
  const releasing = [...rejections.values()].includes('released')
  for (const [key, rows] of cards) {
    const observation = observed.get(key)
    if (!rows[0] || !observation) {
      continue
    }
    for (const row of rows) {
      const owed = () => owedOf(row)
      const rejection = rejections.get(row)
      const isRetryableOwed = rejection === 'transient'
      // A final failure blocks older transient rows too: none is due while it holds.
      const retryDue =
        !held &&
        (rejection === 'released' ||
          (isRetryableOwed && !releasing && (input.retryRejected?.due(row) ?? false)))
      if (isRetryableOwed) {
        retryableRejected.push(row)
      }
      const decision = settleStructuredMailAttempt(
        db,
        row,
        observation,
        owed,
        input.repoint,
        retryDue
      )
      if (decision.outstanding) {
        outstanding.add(row.message_id)
      }
      if (decision.resend) {
        resend.push({ row, renew: decision.renew, ...(retryDue ? { probe: true as const } : {}) })
      }
      if (decision.wake) {
        wake.add(row.session_id)
      }
      released ||= decision.released
    }
  }
  input.overdue?.waiting(
    [...cards.values()].flatMap((rows) => {
      const state = observed.get(`${rows[0]?.session_id}\0${rows[0]?.operation_id}`)?.state
      return state?.kind === 'waiting' && state.handingOver === true ? rows : []
    })
  )
  input.retryRejected?.rejected(retryableRejected)
  await Promise.all(
    [...wake].map((sessionId) => Promise.resolve(host.wakeQueue(sessionId, mailboxHandle)))
  )
  return { outstanding, resend, released }
}

/** A message whose own id the chat never saw, of a card the chat's journal has: the lane stopped
 *  between the card's admission and moving its reservations under the card's id. It settles with that
 *  card, as it would have. */
async function joinAdmittedCards(
  db: OrchestrationDb,
  host: Pick<StructuredMailboxPointerHost, 'observe' | 'observeMail'>,
  cards: Map<string, StructuredMailSendRow[]>,
  observed: Map<string, JournalMailObservation>
): Promise<void> {
  // A group added here is a card the journal has, so the loop passes over it.
  for (const [key, rows] of cards) {
    if (observed.get(key)?.state.kind !== 'absent') {
      continue
    }
    const kept: StructuredMailSendRow[] = []
    for (const row of rows) {
      const cardId = structuredMailCardIdOf(row.operation_id)
      const cardKey = `${row.session_id}\0${cardId}`
      if (cardId === row.operation_id) {
        kept.push(row)
        continue
      }
      let card = observed.get(cardKey)
      if (!card) {
        card = await observeStructuredMailAttempt(host, { ...row, operation_id: cardId })
        observed.set(cardKey, card)
      }
      const [joined] =
        card.state.kind === 'absent'
          ? [row]
          : db.structuredMailSends.moveStructuredMailSends([row], cardId)
      if (joined && joined.operation_id === cardId) {
        cards.set(cardKey, [...(cards.get(cardKey) ?? []), joined])
      } else {
        kept.push(row)
      }
    }
    cards.set(key, kept)
  }
}

/** The mailbox's attempt for this message is still this one, for this chat. */
function isCurrentAttempt(db: OrchestrationDb, row: StructuredMailSendRow): boolean {
  const current = db.structuredMailSends.getStructuredMailSend(row.mailbox_handle, row.message_id)
  return current?.operation_id === row.operation_id && current.session_id === row.session_id
}

export type StructuredMailSettlement = {
  outstanding: Set<string>
  resend: StructuredMailResend[]
  released: boolean
}
