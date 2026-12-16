import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'

function speaks(row: NativeChatMessage): boolean {
  const { hasText, hasImages } = deriveNativeChatRowContent(row.blocks)
  return row.role === 'assistant' && (hasText || hasImages)
}

/** Copy and ⋯ wait for the turn to settle, then sit under its last words only: a reply no later reply
 *  outspeaks before the next message to the agent or the turn's end. Other rows keep their own. */
export function mobileNativeChatReplyHasActions(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  index: number,
  inLiveWorkingTurn: (index: number) => boolean
): boolean {
  // Only a reply that speaks draws them; each scan stops at the next one, so a pass over the chat is linear.
  if (!speaks(rows[index]!)) {
    return true
  }
  if (inLiveWorkingTurn(index)) {
    return false
  }
  for (let next = index + 1; next < rows.length; next++) {
    if (turnKeys[next] !== turnKeys[index]) {
      return true
    }
    if (rows[next]!.role === 'user') {
      // A message you sent into the running turn (a steer) stays in its turn; the agent keeps going, so
      // the actions wait for the turn's real last words. Without turn keys every message ends a turn.
      if (turnKeys[index] === undefined) {
        return true
      }
      continue
    }
    if (speaks(rows[next]!)) {
      return false
    }
  }
  return true
}

/** The one reply that draws copy and ⋯: the chat's newest words once its turn settles, with nothing you
 *  sent after them. Every other reply opens the same actions on long-press. */
export function mobileNativeChatLatestReplyIndex(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  inLiveWorkingTurn: (index: number) => boolean
): number {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!
    if (row.role === 'user' && row.from === undefined) {
      return -1
    }
    if (speaks(row)) {
      return mobileNativeChatReplyHasActions(rows, turnKeys, index, inLiveWorkingTurn) ? index : -1
    }
  }
  return -1
}
