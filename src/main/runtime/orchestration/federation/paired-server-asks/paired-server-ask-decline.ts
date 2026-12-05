// Declining a paired server's ask: its asker hears it by the reply route, once, by the ask's id.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { ClientAskPayload } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { parseBotAddress } from '../../../../../shared/bot-roster'
import { queuePeerMailReply } from '../peer-mail/peer-mail-delivery'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import {
  dropPairedServerAsk,
  type PairedServerAskRow
} from '../../db/federation/paired-server-asks-store'
import { noPairedAskEffects, type PairedAskEffects } from './paired-server-ask-effects'
import { replySubject } from '../../../../../shared/orchestration/mailbox/reply-subject'

export function isDeclined(
  db: OrchestrationDb,
  conversationId: string,
  messageId: string
): boolean {
  return (
    db.db
      .prepare(
        `SELECT 1 FROM federation_relay_items
         WHERE dispatch_id = ? AND direction = 'to_home' AND message_id = ?`
      )
      .get(conversationId, `${messageId}_declined`) !== undefined
  )
}

/** Why an ask was declined, as its asker reads it; plain "Declined" when no reason helps it. */
export type PairedServerDeclineReason =
  | { kind: 'declined' }
  | { kind: 'server_blocked'; serverName: string }
  | { kind: 'no_active_bot' }

function declineBody(machine: string, to: string, reason: PairedServerDeclineReason): string {
  switch (reason.kind) {
    case 'server_blocked':
      return `${machine} doesn't let agents on ${reason.serverName} message its bots. The owner can turn it on in Settings → Bots → Messages from other computers.`
    case 'no_active_bot':
      return `No active bot named ${parseBotAddress(to) ?? to} on ${machine}.`
    case 'declined':
      return `Declined on ${machine}.`
  }
}

/** Its asker hears it was declined by the reply route, so a question settles by its id. The
 *  notice's id follows the ask's, so a replayed import queues no second one. Queued silently: the
 *  write's owner wakes the return flush after commit. Returns whether a notice was queued. */
export function declinePairedServerAsk(
  runtime: Pick<OrcaRuntimeService, 'readMachineName'>,
  db: OrchestrationDb,
  ask: { conversationId: string; messageId: string; to: string; subject: string },
  reason: PairedServerDeclineReason = { kind: 'declined' }
): boolean {
  const noticeId = `${ask.messageId}_declined`
  if (isDeclined(db, ask.conversationId, ask.messageId)) {
    return false
  }
  const machine = runtime.readMachineName()
  queuePeerMailReply(db, ask.conversationId, noticeId, {
    senderLabel: `${ask.to} on ${machine}`,
    fromAddress: ask.to,
    subject: replySubject(ask.subject),
    body: declineBody(machine, ask.to, reason),
    threadId: ask.messageId,
    replyTo: ask.messageId,
    notice: { requestId: ask.messageId }
  })
  return true
}

/** A held ask is declined once: its row goes, and its asker is told, even when it can't be read.
 *  Both in one write, so an interruption leaves the row and no notice, or neither. Returns what the
 *  caller publishes once its own write has committed. */
export function declineHeldPairedServerAsk(
  runtime: Pick<OrcaRuntimeService, 'readMachineName' | 'getOrchestrationDb'>,
  row: PairedServerAskRow,
  reason?: PairedServerDeclineReason
): PairedAskEffects {
  const db = runtime.getOrchestrationDb()
  const ask = ClientAskPayload.safeParse(safeJson(row.payload))
  const effects = noPairedAskEffects()
  effects.noticeQueued = runLifecycleWriteTransaction(db.db, 'paired_ask_held_decline', () =>
    dropPairedServerAsk(db, row.message_id)
      ? declinePairedServerAsk(
          runtime,
          db,
          {
            conversationId: row.conversation_id,
            messageId: row.message_id,
            to: ask.success ? ask.data.to : `bot:${row.bot_id}`,
            subject: ask.success ? ask.data.subject : 'Message'
          },
          reason
        )
      : false
  )
  return effects
}

export function safeJson(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}
