// An owner's answer is never written into its mail: the mail only says an answer came, and the agent that
// asked reads the answer through the identity it proves on each read. Anyone else holding the mailbox,
// a shell in the pane, another agent or a later one, sees only the notice.
import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { isSameAgent, type OwnerMessageAuthor, type OwnerMessageRow } from './owner-message-rows'

export function questionAnswerNotice(questionId: string): string {
  return `Your owner answered question ${questionId}. Only the agent that asked can read the answer: it shows here for that agent, and in its \`orca question list\`.`
}

function answerBody(questionId: string, text: string): string {
  return `${text}\n\nOnce you have recorded this answer, run \`orca question remove ${questionId}\`.`
}

/** The notice the mail `mailId` carries and the answer behind it, when `reader` is the agent that asked. */
export function ownAnswerOf(
  db: OrchestrationDb,
  mailId: string,
  reader: OwnerMessageAuthor
): { questionId: string; notice: string; body: string } | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * of the owner_messages table.
  const row = db.db.prepare('SELECT * FROM owner_messages WHERE answer_mail_id = ?').get(mailId) as
    | OwnerMessageRow
    | undefined
  if (!row || row.answer_text === null || !isSameAgent(row, reader)) {
    return null
  }
  return {
    questionId: row.id,
    notice: questionAnswerNotice(row.id),
    body: answerBody(row.id, row.answer_text)
  }
}

const chatReader = (sessionId: string): OwnerMessageAuthor => ({
  worktreeId: null,
  paneKey: null,
  orcaSessionId: sessionId,
  processIncarnation: null,
  launchTokenHash: null,
  askerHost: null
})

/** The mail as the chat `sessionId` that Orca pushes it to reads it: with the answer for the chat that
 *  asked, as it was. */
export function answerMailForChat(
  db: OrchestrationDb,
  message: MessageRow,
  sessionId: string | undefined
): MessageRow {
  if (!sessionId || !message.id.startsWith('msg_question_answer_')) {
    return message
  }
  const own = ownAnswerOf(db, message.id, chatReader(sessionId))
  return own ? { ...message, body: own.body } : message
}

/** A card carried the whole mail into the chat `sessionId`: an answer it asked for was read there. */
export function noteChatReadAnswer(db: OrchestrationDb, mailId: string, sessionId: string): void {
  const own = mailId.startsWith('msg_question_answer_')
    ? ownAnswerOf(db, mailId, chatReader(sessionId))
    : null
  if (own) {
    db.ownerQuestionAnswers.noteRead([own.questionId])
  }
}
