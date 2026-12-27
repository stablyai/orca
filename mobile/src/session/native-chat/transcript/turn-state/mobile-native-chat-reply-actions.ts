import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'

function speaks(row: NativeChatMessage): boolean {
  if (row.role !== 'assistant') {
    return false
  }
  const { hasText, hasImages } = deriveNativeChatRowContent(row.blocks)
  return hasText || hasImages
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
      } else if (!laterKeylessSpeaker && speaks(row)) {
        if (!inLiveWorkingTurn(index)) {
          indices.add(index)
        }
        laterKeylessSpeaker = true
      }
      continue
    }
    if (!seenTurns.has(turnKey) && speaks(row)) {
      if (!inLiveWorkingTurn(index)) {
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
  if (!isWorking) {
    return indices
  }
  // We add replies from newest to oldest.
  const [newest] = indices
  if (newest === undefined) {
    return indices
  }
  // A person's message or a newer reply after it keeps it settled.
  for (let index = newest + 1; index < rows.length; index += 1) {
    const row = rows[index]!
    if (
      row.role === 'user' ||
      (row.role === 'assistant' && deriveNativeChatRowContent(row.blocks).hasText)
    ) {
      return indices
    }
  }
  const settled = new Set(indices)
  settled.delete(newest)
  return settled
}

/** A turn's actions sit under its last reply that draws, as on desktop. */
export function mobileNativeChatDrawnReplyActions(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  actions: ReadonlySet<number>,
  undrawnRows: ReadonlySet<number>,
  foldedRows: ReadonlySet<number>
): ReadonlySet<number> {
  const undrawn = [...actions].filter((index) => undrawnRows.has(index))
  if (undrawn.length === 0) {
    return actions
  }
  const drawn = new Set(actions)
  for (const last of undrawn) {
    drawn.delete(last)
    for (let index = last - 1; index >= 0 && turnKeys[index] === turnKeys[last]; index -= 1) {
      if (!undrawnRows.has(index) && !foldedRows.has(index) && speaks(rows[index]!)) {
        drawn.add(index)
        break
      }
    }
  }
  return drawn
}
