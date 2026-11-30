import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { StructuredMailboxPointerHost } from '../structured-pointer/structured-mailbox-pointer-host-contract'
import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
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
  const replaced = new Map<string, string>()
  // Once per chat after the pass, however many of its cards the queue may now hand over.
  const wake = new Set<string>()
  let released = false
  // Rows of one card share its operation: one observation serves them all.
  const observed = new Map<string, Promise<JournalMailObservation>>()
  const observe = (row: StructuredMailSendRow, fresh = false) => {
    const key = `${row.session_id}\0${row.operation_id}`
    if (fresh || !observed.has(key)) {
      observed.set(key, observeStructuredMailAttempt(host, row))
    }
    return observed.get(key)!
  }
  for (const row of db.getStructuredMailSends(mailboxHandle)) {
    let observation = await observe(row)
    if (
      input.owed(row.session_id, [row.message_id]) === 'stale' &&
      observation.state.kind === 'waiting'
    ) {
      await host.withdraw(row.session_id, row.operation_id)
      observation = await observe(row, true)
    }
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
    if (decision.released && observation.state.kind === 'withdrawn') {
      replaced.set(row.message_id, row.operation_id)
    }
    released ||= decision.released
  }
  wake.forEach((sessionId) => host.wakeQueue(sessionId))
  return { outstanding, resend, released, replaced }
}

export type StructuredMailSettlement = {
  outstanding: Set<string>
  resend: StructuredMailResend[]
  released: boolean
  /** Messages Orca withdrew from a waiting card, by that card's operation: sent again in its place. */
  replaced: Map<string, string>
}
