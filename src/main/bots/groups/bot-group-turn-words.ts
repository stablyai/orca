// The history is JSON on one line, so nothing said in the room can end its block early. That line may
// hold U+2028, which `.` does not match.
const BEFORE_POST_WORDS =
  /^(?:This thread is titled [^\n]*\n)?You are responding in the shared group [^\n]*\n\n<quoted_room_history>\n[^\n]*\n<\/quoted_room_history>\n\n(?:[^\n]*\n\n)?[^\n]* \(room message [^)\s]*\):\n/

/** The words of the post a room turn serves, without what `botGroupTurnBody` wrote around them, such
 *  as the room's history; any other message as it is. */
export function botGroupTurnWords(text: string): string {
  return text.replace(BEFORE_POST_WORDS, '')
}

/** Whether a message is a room turn's, as `botGroupTurnBody` wrote it. */
export const isBotGroupTurnText = (text: string): boolean => BEFORE_POST_WORDS.test(text)
