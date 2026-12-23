// Updates that arrived on their own after a turn share one time over the first of them.
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotChatRowKind } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { MobileNativeChatStamp } from '../messages/MobileNativeChatTimeStamp'

/** By the row that opens the run. `opens`: a turn's break sits above the row. */
export function mobileBotUpdateStamps(
  rows: readonly NativeChatMessage[],
  opens: (index: number, row: NativeChatMessage) => boolean,
  /** Folded into a line with its updates, whatever it is on its own (a run that failed). */
  folded: (id: string) => boolean
): ReadonlyMap<string, MobileNativeChatStamp> {
  const stamps = new Map<string, MobileNativeChatStamp>()
  let first: { id: string; from: number } | null = null
  rows.forEach((row, index) => {
    const kind = nativeChatBotChatRowKind(row)
    if (kind === 'hidden') {
      return
    }
    if (kind !== 'update' && !folded(row.id)) {
      first = null
      return
    }
    const at = row.timestamp
    if (at === null || !Number.isFinite(at)) {
      return
    }
    if (!first && (index === 0 || opens(index, row))) {
      first = { id: row.id, from: at }
    }
    if (first) {
      stamps.set(first.id, { from: first.from, to: Math.max(first.from, at) })
    }
  })
  return stamps
}
