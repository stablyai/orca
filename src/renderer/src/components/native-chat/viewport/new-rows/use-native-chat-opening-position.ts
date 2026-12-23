import { useContext, useLayoutEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatSlotKey } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  useNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import { hasNativeChatReadingPosition } from '../navigation/use-native-chat-reading-position'
import {
  nativeChatLeftAt,
  nativeChatMissedRows,
  type NativeChatLeftAt
} from './native-chat-new-rows-marker'

export function useNativeChatOpeningPosition({
  transcriptKey,
  isVisible,
  ready,
  slots,
  waitingSlots,
  readerAtEnd,
  jumpToMessage
}: {
  transcriptKey: string
  isVisible: boolean
  ready: boolean
  slots: readonly NativeChatTranscriptSlot[]
  waitingSlots: readonly NativeChatTranscriptSlot[]
  readerAtEnd: () => boolean
  jumpToMessage: (id: string) => void
}): void {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatOpenAtFirstUnread === true
  )
  const tab = useContext(NativeChatViewTabContext)
  // The visible divider can persist until the reader answers. A jump only covers the latest absence.
  const { saved, write } = useNativeChatViewMemory<NativeChatLeftAt>(
    `opening-position:${transcriptKey}`,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const place = useRef({ write, left: saved })
  const opened = useRef(false)
  const latest = useRef({ slots, waitingSlots, enabled })
  useLayoutEffect(() => {
    latest.current = { slots, waitingSlots, enabled }
  })
  useLayoutEffect(() => {
    if (place.current.write !== write) {
      place.current = { write, left: saved }
    }
    if (!isVisible) {
      return
    }
    return () => {
      if (opened.current) {
        const rows = latest.current
        place.current.left = rows.enabled
          ? nativeChatLeftAt(rows.slots, rows.waitingSlots)
          : undefined
        write(place.current.left)
        opened.current = false
      }
    }
  }, [isVisible, saved, write])
  useLayoutEffect(() => {
    const first = slots[0]
    if (!isVisible || !ready || !first || opened.current) {
      return
    }
    opened.current = true
    // An explicit reading position takes precedence, including on a released tab's fresh mount.
    if (!enabled || !readerAtEnd() || (tab && hasNativeChatReadingPosition(tab, transcriptKey))) {
      return
    }
    const { left } = place.current
    // A newly sent prompt alone still follows the send preference.
    if (!left && slots.length === 1 && first.kind === 'message' && first.message.role === 'user') {
      return
    }
    const target = left ? nativeChatMissedRows(slots, left)?.key : nativeChatSlotKey(first)
    if (target !== undefined) {
      jumpToMessage(target)
    }
  }, [enabled, isVisible, ready, slots, tab, transcriptKey, readerAtEnd, jumpToMessage])
}
