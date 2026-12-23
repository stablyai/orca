// Updates that arrived on their own after a turn share one time over the first of them.
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotChatRowKind } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { drawsNoBotRow, isMobileBotUpdate } from './mobile-bot-update-groups'
import type { MobileNativeChatStamp } from '../messages/MobileNativeChatTimeStamp'

/** Updates this long after what came before them get a time, though no turn's break parts them. */
const QUIET_MS = 15 * 60_000

/** By a run's first row, which is also the one its group draws at. `opens`: a turn's break sits above
 *  the row. */
export function mobileBotUpdateStamps(
  rows: readonly NativeChatMessage[],
  opens: (index: number, row: NativeChatMessage) => boolean
): ReadonlyMap<string, MobileNativeChatStamp> {
  const stamps = new Map<string, MobileNativeChatStamp>()
  let run: { id: string; from: number; to: number; parted: boolean } | null = null
  let before: number | null = null
  let anyDrawn = false
  const end = (): void => {
    if (run && (run.parted || (before !== null && run.to - before >= QUIET_MS))) {
      const { id, from, to, parted } = run
      stamps.set(id, { from, to, ...(parted ? {} : { spaced: true }) })
    }
    run = null
  }
  rows.forEach((row, index) => {
    const at = row.timestamp !== null && Number.isFinite(row.timestamp) ? row.timestamp : null
    if (drawsNoBotRow(row) || nativeChatBotChatRowKind(row) === 'hidden') {
      return
    }
    const leads = !anyDrawn
    anyDrawn = true
    if (!isMobileBotUpdate(row)) {
      end()
      before = at ?? before
    } else if (at !== null) {
      run ??= { id: row.id, from: at, to: at, parted: leads || opens(index, row) }
      // The journal's order isn't always the clock's.
      run = { ...run, from: Math.min(run.from, at), to: Math.max(run.to, at) }
    }
  })
  end()
  return stamps
}
