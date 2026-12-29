/** The one reminder a bot gets that a question it took is still open, before its asker is told. */

import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { botQuestionReminderId } from '../../../../orchestration/db/bot-requests/bot-question-reminder-id'
import { BOT_SIDE_CHAT_NOTICE_SENDER } from '../../../../orchestration/db/messages/message-orca-provenance'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'
import { chatOrcaCli } from '../../../../orchestration/workers/launch/orchestration-cli-command'
import {
  botRequestSenderName,
  type BotRequestRecord
} from '../../../../../bots/requests/bot-request-view'
import { replySubject } from '#shared/orchestration/mailbox/reply-subject'
import { botRequestRecord } from './bot-request-record'

function reminderText(record: BotRequestRecord, question: MessageRow, cli: string): string {
  const { id } = question
  const asker = botRequestSenderName(record, question.from_handle)
  return `${asker}'s question ${id} is still open, and what you write in this chat doesn't reach ${asker}. Send your answer with \`${cli} orchestration reply --id ${id} --body '<answer>'\`; if you can't answer it, reply with why. If an agent you started is still working on it, don't reply yet: link it with \`${cli} orchestration send --to dispatch:<id> --for ${id} --subject 'For this question' --body '<note>'\`, and Orca waits for it. If you do neither, Orca tells ${asker} that you ended without answering.`
}

/** Mails the reminder to the question's own mailbox; false when it was already sent, or a group
 *  room holds the question. Runs inside the notice decision's write. */
export function remindQuestionTaker(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  question: MessageRow,
  takerSession: string
): boolean {
  const id = botQuestionReminderId(question.id)
  const record = botRequestRecord(db, question.id)
  if (!record || record.group || db.inbox.getMessageById(id)) {
    return false
  }
  const mailbox = question.to_handle
  db.messages.insertMessage({
    id,
    // The sender whose listed requests a turn acts for, so the reminded turn keeps the question's askers.
    from: BOT_SIDE_CHAT_NOTICE_SENDER,
    orcaAuthored: 'side-chat-notice',
    payload: JSON.stringify({ incomingRequestIds: [question.id] }),
    to: mailbox,
    ...(mailbox.startsWith('run:') ? { runId: mailbox.slice('run:'.length) } : {}),
    subject: replySubject(question.subject),
    body: reminderText(record, question, chatOrcaCli(takerSession))
  })
  queueMicrotask(() => runtime.parts.mail.notifyMessageArrived(mailbox, 'status'))
  // Decided again once delivery had its chance to start, so one that never does can't hold the asker.
  setImmediate(() => noteQuestionEdge({ kind: 'mailbox', mailbox }))
  return true
}
