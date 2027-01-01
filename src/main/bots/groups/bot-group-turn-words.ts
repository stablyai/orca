import { BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL } from '#shared/bots/groups/bot-group-announcement'

// The history is JSON on one line, so nothing said in the room can end its block early. That line may
// hold U+2028, which `.` does not match.
const BEFORE_POST_WORDS =
  /^(?:This thread is titled [^\n]*\n)?You are responding in the shared group [^\n]*\n\n<quoted_room_history>\n[^\n]*\n<\/quoted_room_history>\n\n(?:[^\n]*\n\n)?[^\n]* \(room message [^)\s]*\):\n/

function turnTextWithoutAnnouncement(text: string): string | null {
  const titleEnd = text.startsWith('This thread is titled ') ? text.indexOf('\n') + 1 : 0
  const afterTitle = text.slice(titleEnd)
  const announcementStart = `${BOT_GROUP_ANNOUNCEMENT_PROMPT_LABEL}\n`
  const announcementEnd = afterTitle.startsWith(announcementStart)
    ? afterTitle.indexOf('\n\n', announcementStart.length)
    : -1
  if (announcementEnd === -1) {
    return null
  }
  const without = `${text.slice(0, titleEnd)}${afterTitle.slice(announcementEnd + 2)}`
  return BEFORE_POST_WORDS.test(without) ? without : null
}

/** The words of the post a room turn serves, without what `botGroupTurnBody` wrote around them, such
 *  as the room's history; any other message as it is. */
export function botGroupTurnWords(text: string): string {
  return (turnTextWithoutAnnouncement(text) ?? text).replace(BEFORE_POST_WORDS, '')
}

/** Whether a message is a room turn's, as `botGroupTurnBody` wrote it. */
export function isBotGroupTurnText(text: string): boolean {
  return BEFORE_POST_WORDS.test(turnTextWithoutAnnouncement(text) ?? text)
}
