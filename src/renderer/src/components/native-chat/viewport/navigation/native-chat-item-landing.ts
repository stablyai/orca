import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKeyAt
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

/** What the committed transcript holds for an item jump; landing on a drawn row never reads or holds history. */
export type NativeChatItemLanding = 'landed' | 'undrawn' | 'unloaded'

export type NativeChatItemView = {
  journalItems: readonly AgentJournalRenderItem[] | undefined
  slots: readonly NativeChatTranscriptSlot[]
  /** Rows held behind the running turn, drawn after the window. */
  waitingSlots: readonly NativeChatTranscriptSlot[]
  conversation: readonly NativeChatMessage[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  readerLeavesEnd: () => void
  scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  /** Pins and scrolls to a drawn transcript row. */
  land: (messageId: string, offset: number | undefined) => void
}

/** A waiting message's drawn row: those rows sit after the window, unindexed. */
function waitingRowOf(
  container: HTMLElement | null,
  waitingSlots: readonly NativeChatTranscriptSlot[],
  messageId: string
): HTMLElement | null {
  const index = waitingSlots.findIndex(
    (_, at) => nativeChatSlotKeyAt(waitingSlots, at) === messageId
  )
  return index === -1
    ? null
    : (container?.querySelector<HTMLElement>(`[data-native-chat-waiting-index="${index}"]`) ?? null)
}

/** Lands on an item already loaded; `undrawn` is loaded but drawn by nothing, `unloaded` waits for older history. */
export function nativeChatItemLanding(
  target: { id: string; offset?: number },
  view: NativeChatItemView
): NativeChatItemLanding {
  const pending = view.journalItems?.find((item) => item.itemId === target.id)?.body
  if (
    (pending?.kind === 'approval' || pending?.kind === 'question') &&
    pending.resolution.state === 'pending'
  ) {
    return 'landed'
  }
  const index = nativeChatSlotIndexOf(view.slots, target.id)
  const waiting =
    index < 0 && target.offset !== undefined
      ? waitingRowOf(view.scrollRef.current, view.waitingSlots, target.id)
      : null
  if (waiting) {
    view.readerLeavesEnd()
    view.scrollMessageToTop(waiting, 'start', target.offset)
    return 'landed'
  }
  // A returning reader's row inside a collapsed turn is loaded but drawn by nothing; don't page for it.
  if (
    index < 0 &&
    target.offset !== undefined &&
    view.conversation.some((message) => message.id === target.id)
  ) {
    return 'undrawn'
  }
  if (index < 0) {
    return 'unloaded'
  }
  view.land(target.id, target.offset)
  return 'landed'
}
