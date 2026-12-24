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
  const seenTurns = new Set<string>()
  let laterKeylessSpeaker = false
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const turnKey = turnKeys[index]
    const row = rows[index]!
    if (turnKey === undefined) {
      if (row.role === 'user') {
        laterKeylessSpeaker = false
      } else if (speaks(row)) {
        if (!laterKeylessSpeaker && !inLiveWorkingTurn(index)) {
          indices.add(index)
        }
        laterKeylessSpeaker = true
      }
      continue
    }
    if (speaks(row)) {
      if (!seenTurns.has(turnKey) && !inLiveWorkingTurn(index)) {
        indices.add(index)
      }
      seenTurns.add(turnKey)
    }
  }
  return indices
}

/** While the agent still works, its newest reply is not the end of its work, even past its turn. */
export function mobileNativeChatSettledReplyActions(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  inLiveWorkingTurn: (index: number) => boolean,
  isWorking: boolean
): ReadonlySet<number> {
  const indices = mobileNativeChatReplyActionIndices(rows, turnKeys, inLiveWorkingTurn)
  const newest = Math.max(-1, ...indices)
  // A person's message or a newer reply after it means the live reply is past it, and keeps it settled.
  const passed = rows
    .slice(newest + 1)
    .some(
      (row) =>
        row.role === 'user' ||
        (row.role === 'assistant' && deriveNativeChatRowContent(row.blocks).hasText)
    )
  if (!isWorking || newest < 0 || passed) {
    return indices
  }
  const settled = new Set(indices)
  settled.delete(newest)
  return settled
}
