/** Timed rows on the desktop's transcript slots: each draws after the newest message before it. */
import { useMemo } from 'react'
import { stageBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { timedSlotMessages } from './native-chat-timed-slot-messages'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import { anchorNativeChatTimedRows } from '../../../../../../shared/native-chat/transcript/native-chat-timed-row-anchors'

export type NativeChatTimedRow = { key: string; at: number; node: React.ReactNode }

export type NativeChatTimedRowPlacement = {
  /** Keyed by message id: the rows drawn after that message, oldest first. */
  afterMessage: ReadonlyMap<string, readonly NativeChatTimedRow[]>
  /** Rows in a conversation with no dated message, drawn at its end. */
  unplaced: readonly NativeChatTimedRow[]
}

// Separators no key or message id contains.
const FIELD = '\u0000'
const ROW = '\u0001'

/** Stable while no row changes the message it follows, so streaming text does not redraw every row. */
export function useNativeChatTimedRows(
  slots: readonly NativeChatTranscriptSlot[],
  rows: readonly NativeChatTimedRow[] | undefined,
  /** False when the unfiltered transcript has dated messages but this view hid all of them: a row
   *  older than those messages keeps waiting for its history instead of drawing at the end. */
  unplacedWhenUndated = true
): NativeChatTimedRowPlacement | null {
  // A string, so the memo below sees a change only when some row's anchor does.
  // A streamed text revision dates its messages as its base did, so its anchors are its base's.
  const laidOut = stageBesideStreamedText(slots)
  const anchors = useMemo(
    () =>
      rows?.length
        ? anchorNativeChatTimedRows(timedSlotMessages(laidOut), rows)
            .map(([key, messageId]) => `${key}${FIELD}${messageId ?? ''}`)
            .join(ROW)
        : '',
    [laidOut, rows]
  )
  return useMemo(() => {
    if (!rows?.length) {
      return null
    }
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const afterMessage = new Map<string, NativeChatTimedRow[]>()
    const unplaced: NativeChatTimedRow[] = []
    for (const pair of anchors.split(ROW)) {
      const [key, messageId] = pair.split(FIELD)
      const row = byKey.get(key)
      if (!row) {
        continue
      }
      if (messageId) {
        const group = afterMessage.get(messageId)
        if (group) {
          group.push(row)
        } else {
          afterMessage.set(messageId, [row])
        }
      } else if (unplacedWhenUndated) {
        unplaced.push(row)
      }
    }
    return { afterMessage, unplaced }
  }, [anchors, rows, unplacedWhenUndated])
}
