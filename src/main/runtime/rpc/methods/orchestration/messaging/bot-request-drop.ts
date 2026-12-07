/** Dropping open bot requests when a bot is paused or deleted, or one of its chats is replaced or deleted. */

import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { runLifecycleWriteTransaction } from '../../../../orchestration/db/lifecycle-write-transaction-runner'
import {
  stampQuestionTakes,
  type MailTaker
} from '../../../../orchestration/db/messages/mail-taker'
import { ensureSenderRecords, tellSender } from './bot-request-sender-notice'

/** Requests a bot will never answer: it was paused or deleted, or its Chat replaced or deleted. */
export async function dropUnreadBotRequests(
  runtime: OrcaRuntimeService,
  botId: string,
  why: 'paused' | 'deleted' | 'new-chat' | 'chat-deleted',
  /** Only those mailed to this conversation (the Chat a new one replaced, or a deleted chat). */
  onlyTo?: string
): Promise<void> {
  try {
    const db = runtime.getOrchestrationDb()
    const matchesTarget = (message: MessageRow) => !onlyTo || message.to_handle.endsWith(onlyTo)
    const unread = db.listUnreadBotRequests(botId).filter(({ message }) => matchesTarget(message))
    // A question is dropped as a take: the reconciler tells its asker, and retries an asker it
    // can't verify yet. One being handed to the chat now is taken unread; a handover that still
    // reaches the chat reads it, and a later answer still lands.
    for (const { request, message } of unread) {
      if (request.purpose === 'question') {
        runLifecycleWriteTransaction(db.db, 'drop_bot_question', () => {
          const dropped: MailTaker = { kind: 'dropped', why }
          if (db.getStructuredMailSendsForMessages([message.id]).length === 0) {
            db.markAsRead([message.id], dropped)
          } else {
            stampQuestionTakes(db, [message.id], dropped)
          }
        })
      }
    }
    const droppedById = new Map<string, MessageRow>()
    for (const { request, message } of unread) {
      if (request.purpose !== 'question') {
        droppedById.set(message.id, message)
      }
    }
    for (const { message } of db.listOpenBotHandoffs(botId)) {
      if (matchesTarget(message)) {
        droppedById.set(message.id, message)
      }
    }
    const dropped = [...droppedById.values()]
    await ensureSenderRecords(runtime, dropped)
    for (const message of dropped) {
      const wasRead = Boolean(message.read)
      // Read in the same write as its outcome and notice, so the drop is never half done.
      tellSender(
        runtime,
        db,
        message,
        'dropped',
        why,
        undefined,
        wasRead ? () => {} : () => db.markAsRead([message.id], { kind: 'dropped', why }),
        wasRead
      )
    }
  } catch (error) {
    // The change itself stands; only the senders go untold.
    console.warn('[bots] could not tell senders of dropped bot requests', error)
  }
  // A paused or deleted bot's chat no longer takes mail: a question it read waits on nothing now.
  runtime.questionReconciler?.decideAll()
}
