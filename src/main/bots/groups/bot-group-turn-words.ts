// The history is JSON on one line, so nothing said in the room can end its block early.
const BEFORE_POST_WORDS =
  /^(?:This thread is titled .*\n)?You are responding in the shared group .*\n\n<quoted_room_history>\n.*\n<\/quoted_room_history>\n\n(?:.*\n\n)?.* \(room message [^)]*\):\n/

/** The words of the post a room turn serves, without what `botGroupTurnBody` wrote around them, such
 *  as the room's history; any other message as it is. */
export function botGroupTurnWords(text: string): string {
  return text.replace(BEFORE_POST_WORDS, '')
}
