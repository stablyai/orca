import { useContext, useLayoutEffect, useRef } from 'react'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { MAX_RETAINED_OWN_ITEMS } from '#shared/agent-session/view/structured-agent-session-item-retention'
import { NATIVE_CHAT_INITIAL_LIMIT } from '@/runtime/native-chat/session-read/native-chat-pagination'
import {
  hasNativeChatViewMemoryPrefix,
  NativeChatViewTabContext
} from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'

type LeftPage = {
  slots: readonly NativeChatTranscriptSlot[]
  journalItems: readonly AgentJournalRenderItem[] | undefined
  committedRowSizes: NativeChatTranscriptWindow['committedRowSizes']
  readerAtEnd: () => boolean
}

/** Where the last two screens start: the page shown, and one more so a taller window still opens full. */
function pageStartSequence({ slots, journalItems, committedRowSizes }: LeftPage): number {
  const { height, gap, sizes } = committedRowSizes()
  let room = height * 2
  // Each slot stands for a row, so a walk past the retained rows could not keep more.
  const oldest = Math.max(0, slots.length - MAX_RETAINED_OWN_ITEMS)
  for (let index = slots.length - 1; index >= oldest; index -= 1) {
    const slot = slots[index]!
    room -= (sizes.get(index) ?? slot.estimatedHeight) + gap
    // An image strip is placed by its last view and a subagent's header by none; start at the row before.
    if (room <= 0 && slot.kind === 'message' && !slot.imageViewIds) {
      const first = slot.message.mergedEvents?.at(-1) ?? slot.message
      if (first.journalPosition) {
        return first.journalPosition.sequence
      }
    }
  }
  return journalItems?.[0]?.sequence ?? 0
}

/** Leaving at the end tells the chat's reader where its page starts, so a reopen starts full. */
export function useNativeChatKeptPage(
  keepPageFrom: ((sequence: number | null) => void) | undefined,
  isVisible: boolean,
  page: LeftPage
): void {
  const tab = useContext(NativeChatViewTabContext)
  const committed = useRef(page)
  useLayoutEffect(() => {
    committed.current = page
  })
  // Layout cleanup runs before the reader's passive release, and on a slot swap still sees the outgoing page.
  useLayoutEffect(() => {
    if (!isVisible || !keepPageFrom) {
      return
    }
    return () => {
      const left = committed.current
      if (!left.readerAtEnd()) {
        keepPageFrom(null)
        return
      }
      const pageStart = pageStartSequence(left)
      // A failed restore ends at the end but keeps its bookmark, which the next one must still reach.
      const waitingBookmark =
        tab !== null && hasNativeChatViewMemoryPrefix(tab, 'reading-position:')
      keepPageFrom(
        waitingBookmark
          ? Math.min(pageStart, left.journalItems?.at(-NATIVE_CHAT_INITIAL_LIMIT)?.sequence ?? 0)
          : pageStart
      )
    }
  }, [isVisible, keepPageFrom, tab])
}
