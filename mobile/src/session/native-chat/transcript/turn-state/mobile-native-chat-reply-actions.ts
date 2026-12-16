import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'

function speaks(row: NativeChatMessage): boolean {
  const { hasText, hasImages } = deriveNativeChatRowContent(row.blocks)
  return row.role === 'assistant' && (hasText || hasImages)
}

/** Copy and ⋯ wait for each turn to settle, then sit under its last words only: a reply no later
 *  reply outspeaks before the next turn or, without turn keys, the next user message. */
export function mobileNativeChatReplyActionIndices(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  inLiveWorkingTurn: (index: number) => boolean
): ReadonlySet<number> {
  const indices = new Set<number>()
  let laterSpeakerInTurn = false
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (index < rows.length - 1 && turnKeys[index] !== turnKeys[index + 1]) {
      laterSpeakerInTurn = false
    }
    const row = rows[index]!
    if (row.role === 'user' && turnKeys[index] === undefined) {
      laterSpeakerInTurn = false
      continue
    }
    if (speaks(row)) {
      if (!laterSpeakerInTurn && !inLiveWorkingTurn(index)) {
        indices.add(index)
      }
      laterSpeakerInTurn = true
    }
  }
  return indices
}
