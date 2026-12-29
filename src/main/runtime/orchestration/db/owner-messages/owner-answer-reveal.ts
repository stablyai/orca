import type { MessageRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { isSameAgent, type OwnerMessageAsker, type OwnerMessageRow } from './owner-message-rows'

export function questionAnswerNotice(questionId: string): string {
  return `Your owner answered question ${questionId}. Orca shows the answer only to the agent that asked: here, when that agent checks its mail, and in its \`orca question list\`.`
}

function answerBody(questionId: string, text: string): string {
  return `${text}\n\nOnce you have recorded this answer, run \`orca question remove ${questionId}\`.`
}

export function ownAnswerOf(
  db: OrchestrationDb,
  mailId: string,
  reader: OwnerMessageAsker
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

const chatReader = (sessionId: string): OwnerMessageAsker => ({
  worktreeId: null,
  paneKey: null,
  orcaSessionId: sessionId,
  processIncarnation: null,
  launchTokenHash: null,
  process: null,
  askerHost: null
})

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

export function noteChatReadAnswer(db: OrchestrationDb, mailId: string, sessionId: string): void {
  const own = mailId.startsWith('msg_question_answer_')
    ? ownAnswerOf(db, mailId, chatReader(sessionId))
    : null
  if (own) {
    db.ownerQuestionAnswers.noteRead([own.questionId])
  }
}
