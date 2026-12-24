import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatTurnBarRows } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatBotChatRowKind } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'

type Bars = ReadonlyMap<string, { index: number; above: boolean }>

/** What your message carried (an edited soul or memory) stays right under it: the turn's line moves
 *  below that capsule rather than coming between them. */
export function mobileNativeChatTurnBars(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): Bars {
  const bars = nativeChatTurnBarRows(rows, turnKeys)
  let moved: Map<string, { index: number; above: boolean }> | null = null
  for (const [turnKey, bar] of bars) {
    let index = bar.index + 1
    // The capsule's note is Orca's, written outside the turn as the message went.
    while (!bar.above && turnKeys[index] === undefined && carriesContext(rows[index])) {
      index += 1
    }
    if (index > bar.index + 1 && turnKeys[index] === turnKey) {
      moved ??= new Map(bars)
      moved.set(turnKey, { index, above: true })
    }
  }
  return moved ?? bars
}

function carriesContext(row: NativeChatMessage | undefined): boolean {
  return row?.role === 'system' && nativeChatNoticeBlock(row.blocks)?.botContext !== undefined
}

/** A bot update that came on its own after a turn, such as an automation's run: it starts something
 *  new, so it sits a turn's break below the reply. What your message carried stays with it. */
export function mobileNativeChatArrivesAfterTurn(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  index: number
): boolean {
  const row = rows[index]!
  return (
    index > 0 &&
    turnKeys[index] === undefined &&
    turnKeys[index - 1] !== undefined &&
    !carriesContext(row) &&
    nativeChatBotChatRowKind(row) === 'update' &&
    // Mail opens a turn of its own, but updates in a row stay together.
    nativeChatBotChatRowKind(rows[index - 1]!) !== 'update'
  )
}
