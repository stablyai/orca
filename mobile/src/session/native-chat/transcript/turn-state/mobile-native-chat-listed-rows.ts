import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import { nativeChatMessagesWaitingBehindLiveTurn } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-messages-waiting-behind-live-turn'
import type { mobileNativeChatQuietTurns } from './mobile-native-chat-quiet-turns'

export type MobileNativeChatListedRows = {
  listMessages: readonly NativeChatMessage[]
  waitingRows: { item: NativeChatMessage; index: number }[]
  indexById: ReadonlyMap<string, number> | null
}

/** The rows the list draws, and the sends waiting behind the live turn, which draw after its line. */
export function mobileNativeChatListedRows(
  enabled: boolean,
  rows: readonly NativeChatMessage[],
  quiet: ReturnType<typeof mobileNativeChatQuietTurns> | null,
  stopping: boolean,
  turnJournal: NativeChatTurnJournal | null
): MobileNativeChatListedRows {
  const waiting = enabled
    ? nativeChatMessagesWaitingBehindLiveTurn(
        rows,
        turnJournal?.items,
        stopping,
        turnJournal?.submissions,
        turnJournal ?? {}
      )
    : null
  const ids = waiting?.size ? waiting : null
  if (!ids && !quiet?.ids.size) {
    return { listMessages: rows, waitingRows: [], indexById: null }
  }
  return {
    // Rows merged into a later one are among the quiet ids, and draw inside it.
    listMessages: (quiet?.shown ?? rows).filter((m) => !ids?.has(m.id) && !quiet?.ids.has(m.id)),
    waitingRows: ids
      ? rows.flatMap((item, index) => (ids.has(item.id) ? [{ item, index }] : []))
      : [],
    indexById: new Map(rows.map((message, index) => [message.id, index]))
  }
}
