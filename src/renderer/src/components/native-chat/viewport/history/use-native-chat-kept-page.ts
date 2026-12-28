import { useLayoutEffect, useRef } from 'react'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { MAX_RETAINED_OWN_ITEMS } from '#shared/agent-session/view/structured-agent-session-item-retention'
import { nativeChatSlotOldestSequence } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

type KeptPage = {
  slots: readonly NativeChatTranscriptSlot[]
  journalItems: readonly AgentJournalRenderItem[] | undefined
  /** First slot of the page to keep, or -1 when less than that is loaded. */
  startIndex: number
  readerAtEnd: () => boolean
}

/** Own rows from the page's first slot to the newest; everything loaded when no slot bounds it. */
function keptPageOwnRows({ slots, journalItems = [], startIndex }: KeptPage): number {
  let from: number | undefined
  for (let index = startIndex; index >= 0 && from === undefined; index -= 1) {
    from = nativeChatSlotOldestSequence(slots[index], journalItems)
  }
  let own = 0
  for (
    let index = journalItems.length - 1;
    index >= 0 && own < MAX_RETAINED_OWN_ITEMS;
    index -= 1
  ) {
    const item = journalItems[index]!
    if (from !== undefined && item.sequence < from) {
      break
    }
    own += isRootAgentJournalItem(item) ? 1 : 0
  }
  return own
}

/** Leaving at the end tells the chat's reader how many rows its page takes, so a reopen starts full. */
export function useNativeChatKeptPage(
  keepOwnRows: ((count: number) => void) | undefined,
  isVisible: boolean,
  page: KeptPage
): void {
  const committed = useRef(page)
  useLayoutEffect(() => {
    committed.current = page
  })
  // Layout cleanup runs before the reader's passive release, and on a slot swap still sees the outgoing page.
  useLayoutEffect(() => {
    if (!isVisible || !keepOwnRows) {
      return
    }
    return () =>
      keepOwnRows(committed.current.readerAtEnd() ? keptPageOwnRows(committed.current) : 0)
  }, [isVisible, keepOwnRows])
}
