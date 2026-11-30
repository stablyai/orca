import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { StructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { QueuedMessageOwed } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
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
}): Promise<StructuredMailSettlement> {
  const { db, mailboxHandle, host } = input
  const outstanding = new Set<string>()
  const resend: StructuredMailResend[] = []
  // Once per chat after the pass, however many of its cards the queue may now hand over.
  const wake = new Set<string>()
  let released = false
  // A card's rows settle together, against one observation taken after any withdrawal.
  const cards = new Map<string, StructuredMailSendRow[]>()
  for (const row of db.getStructuredMailSends(mailboxHandle)) {
    const key = `${row.session_id}\0${row.operation_id}`
    const card = cards.get(key)
    if (card) {
      card.push(row)
    } else {
      cards.set(key, [row])
    }
  }
  for (const rows of cards.values()) {
    const first = rows[0]!
    let observation = await observeStructuredMailAttempt(host, first)
    // A card is owed only whole: one a check took part of goes back, and the rest is sent again.
    if (
      observation.state.kind === 'waiting' &&
      rows.some((row) => input.owed(row.session_id, [row.message_id]) === 'stale')
    ) {
      await host.withdraw(first.session_id, first.operation_id)
      observation = await observeStructuredMailAttempt(host, first)
    }
    for (const row of rows) {
      const decision = settleStructuredMailAttempt(db, row, observation, () =>
        input.owed(row.session_id, [row.message_id])
      )
      if (decision.outstanding) {
        outstanding.add(row.message_id)
      }
      if (decision.resend) {
        resend.push({ row, renew: decision.renew })
      }
      if (decision.wake) {
        wake.add(row.session_id)
      }
      released ||= decision.released
    }
  }
  wake.forEach((sessionId) => host.wakeQueue(sessionId))
  return { outstanding, resend, released }
}

export type StructuredMailSettlement = {
  outstanding: Set<string>
  resend: StructuredMailResend[]
  released: boolean
}
