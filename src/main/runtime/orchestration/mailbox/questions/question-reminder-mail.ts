import { createHash } from 'node:crypto'
import { QUESTION_REMINDER_SENDER } from '#shared/orchestration/mailbox/background-wake-sender'
import type { MessageInsert } from '../../db/messages/message-insert'

export type QuestionReminder = {
  runId: string
  generation: number
  dueAt: number
  number: number
}

export function questionReminderMail(
  messageId: string,
  reminder: QuestionReminder
): MessageInsert & { id: string } {
  const { runId, generation, number } = reminder
  const key = createHash('sha256')
    .update(JSON.stringify([messageId, generation, number]))
    .digest('hex')
    .slice(0, 24)
  // A paired worker's message ID is opaque. Only put a safe argument in a command.
  const reply = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(messageId)
    ? ` Reply to the original question with \`orchestration reply --id ${messageId} --body '...'\`.`
    : ''
  return {
    id: `msg_question_reminder_${key}`,
    from: QUESTION_REMINDER_SENDER,
    to: `run:${runId}`,
    subject: 'A worker is waiting for your answer',
    body: `Use the same Orca CLI to check \`orchestration inbox --terminal run:${runId} --pending-questions\`.${reply}`,
    threadId: messageId,
    runId
  }
}
