import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

/** Topo writes a worker's start row itself, so the journal gives it no turn; it belongs to the turn it
 *  sits inside, between that turn's rows (or after them, while nothing newer has a turn). */
export function mobileNativeChatStartRowTurnKeys(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): readonly (string | undefined)[] {
  if (!rows.some((row, index) => row.agentStart && turnKeys[index] === undefined)) {
    return turnKeys
  }
  const keys = [...turnKeys]
  let previous: string | undefined
  rows.forEach((row, index) => {
    if (turnKeys[index] !== undefined) {
      previous = turnKeys[index]
      return
    }
    if (!row.agentStart || previous === undefined) {
      return
    }
    const next = turnKeys.slice(index + 1).find((key) => key !== undefined)
    if (next === undefined || next === previous) {
      keys[index] = previous
    }
  })
  return keys
}
