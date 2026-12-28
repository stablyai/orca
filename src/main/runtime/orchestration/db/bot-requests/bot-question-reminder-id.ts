export const BOT_QUESTION_REMINDER_ID_PREFIX = 'msg_reminder_'

/** The one reminder a question's taker gets. Its id is the "already reminded" mark, so a restart
 *  finds it. */
export const botQuestionReminderId = (questionId: string): string =>
  `${BOT_QUESTION_REMINDER_ID_PREFIX}${questionId}`
