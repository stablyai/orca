import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKeyAt
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'
import type { NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'
import { highlightNativeChatMessageElement } from './use-native-chat-rail-jump-landing'

type ItemJumpTarget = Extract<NativeChatHistoryJumpTarget, { kind: 'item' }>

/** A waiting message's drawn row: those rows sit after the window, unindexed. */
function waitingRowOf(
  container: HTMLElement | null,
  waitingSlots: readonly NativeChatTranscriptSlot[],
  messageId: string,
  requireDrawnMessage?: boolean
): HTMLElement | null {
  const index = waitingSlots.findIndex(
    (slot, at) =>
      nativeChatSlotKeyAt(waitingSlots, at) === messageId &&
      !(requireDrawnMessage && slot.kind === 'message' && slot.drawsMessage === false)
  )
  return index === -1
    ? null
    : (container?.querySelector<HTMLElement>(`[data-native-chat-waiting-index="${index}"]`) ?? null)
}

/** One history-jump step for a single message/item target, shared by bookmarks, bot links and agent.focus. */
export function stepNativeChatItemJump(
  target: ItemJumpTarget,
  deps: {
    journalItems: readonly AgentJournalRenderItem[] | undefined
    slots: readonly NativeChatTranscriptSlot[]
    waitingSlots: readonly NativeChatTranscriptSlot[]
    conversation: readonly NativeChatMessage[]
    scrollRoot: HTMLElement | null
    readerLeavesEnd: () => void
    scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
    holdHistory: () => void
    issueItemJump: (target: ItemJumpTarget) => void
  }
): 'landed' | 'page' | 'stop' {
  const pending = deps.journalItems?.find((item) => item.itemId === target.id)?.body
  const index = nativeChatSlotIndexOf(deps.slots, target.id)
  if (
    (pending?.kind === 'approval' || pending?.kind === 'question') &&
    pending.resolution.state === 'pending'
  ) {
    if (!target.onLanding) {
      return 'landed'
    }
    // Pending approvals/questions render in the prompt dock unless a transcript slot draws them;
    // never report a confirmed scroll-and-highlight when no row was scrolled.
    if (index < 0) {
      return 'stop'
    }
  }
  const waiting =
    index < 0 && (target.offset !== undefined || target.highlight)
      ? waitingRowOf(deps.scrollRoot, deps.waitingSlots, target.id, target.requireDrawnMessage)
      : null
  if (waiting) {
    deps.readerLeavesEnd()
    deps.scrollMessageToTop(waiting, 'start', target.offset)
    if (target.highlight) {
      highlightNativeChatMessageElement(waiting)
    }
    target.onLanding?.(true)
    return 'landed'
  }
  // A returning reader's row inside a collapsed turn is loaded but drawn by nothing; don't page for it.
  if (
    index < 0 &&
    (target.offset !== undefined || target.highlight) &&
    deps.conversation.some((message) => message.id === target.id)
  ) {
    return 'stop'
  }
  // Loaded history already reached or passed this row's sequence anchor without finding it: confirmed gone.
  if (
    index < 0 &&
    target.sequence !== undefined &&
    deps.journalItems !== undefined &&
    deps.journalItems.length > 0 &&
    deps.journalItems[0]!.sequence <= target.sequence
  ) {
    return 'stop'
  }
  if (index < 0) {
    deps.holdHistory()
    return 'page'
  }
  deps.issueItemJump(target)
  return 'landed'
}
