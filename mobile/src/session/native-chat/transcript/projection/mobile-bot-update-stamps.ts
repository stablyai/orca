// Updates that arrived on their own after a turn share one time over the first of them.
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotChatRowKind } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { isMobileBotUpdate } from './mobile-bot-update-groups'
import type { MobileNativeChatStamp } from '../messages/MobileNativeChatTimeStamp'

/** Updates this long after what came before them get a time, though no turn's break parts them. */
const QUIET_MS = 15 * 60_000

/** By the row that opens the run. `opens`: a turn's break sits above the row. */
export function mobileBotUpdateStamps(
  rows: readonly NativeChatMessage[],
  opens: (index: number, row: NativeChatMessage) => boolean
): ReadonlyMap<string, MobileNativeChatStamp> {
  const stamps = new Map<string, MobileNativeChatStamp>()
  let first: string | null = null
  let before: number | null = null
  rows.forEach((row, index) => {
    if (!isMobileBotUpdate(row)) {
      first = nativeChatBotChatRowKind(row) === 'hidden' ? first : null
      before = row.timestamp ?? before
      return
    }
    const at = row.timestamp
    if (at === null || !Number.isFinite(at)) {
      return
    }
    const parted = index === 0 || opens(index, row)
    if (first === null && (parted || (before !== null && at - before >= QUIET_MS))) {
      first = row.id
      stamps.set(first, { from: at, to: at, ...(parted ? {} : { spaced: true }) })
    }
    if (first !== null) {
      // The journal's order isn't always the clock's.
      const { from, to, ...rest } = stamps.get(first)!
      stamps.set(first, { ...rest, from: Math.min(from, at), to: Math.max(to, at) })
    }
  })
  return stamps
}
