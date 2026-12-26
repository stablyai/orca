import type { NativeChatNavigationOptions } from './use-native-chat-transcript-navigation'
import type {
  NativeChatHistoryJumpTarget,
  NativeChatHistoryJumpStep
} from './use-native-chat-history-jump'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import { waitingRowOf } from './native-chat-waiting-row'

type ItemOptions = Pick<
  NativeChatNavigationOptions,
  | 'request'
  | 'slots'
  | 'waitingSlots'
  | 'conversation'
  | 'journalItems'
  | 'scrollRef'
  | 'readerLeavesEnd'
  | 'scrollMessageToTop'
  | 'holdHistory'
  | 'expandFoldedItem'
>

export function nativeChatItemHistoryStep(
  target: Extract<NativeChatHistoryJumpTarget, { kind: 'item' }>,
  {
    request,
    slots,
    waitingSlots,
    conversation,
    journalItems,
    scrollRef,
    readerLeavesEnd,
    scrollMessageToTop,
    holdHistory,
    expandFoldedItem
  }: ItemOptions
): ReturnType<NativeChatHistoryJumpStep> {
  if (target.unfold && expandFoldedItem?.(target.id)) {
    return 'unfolding'
  }
  const { issue, nextRequestId } = request
  const pending = journalItems?.find((item) => item.itemId === target.id)?.body
  if (
    (pending?.kind === 'approval' || pending?.kind === 'question') &&
    pending.resolution.state === 'pending'
  ) {
    return 'landed'
  }
  const index = nativeChatSlotIndexOf(slots, target.id)
  const waiting =
    index < 0 && target.offset !== undefined
      ? waitingRowOf(scrollRef.current, waitingSlots, target.id)
      : null
  if (waiting) {
    readerLeavesEnd()
    scrollMessageToTop(waiting, 'start', target.offset)
    return 'landed'
  }
  // A returning reader's row inside a collapsed turn is loaded but drawn by nothing; don't page for it.
  if (
    index < 0 &&
    target.offset !== undefined &&
    conversation.some((message) => message.id === target.id)
  ) {
    return 'stop'
  }
  // Loaded history already reached or passed this row's sequence anchor without finding it: confirmed gone.
  if (
    index < 0 &&
    target.sequence !== undefined &&
    journalItems !== undefined &&
    journalItems.length > 0 &&
    journalItems[0]!.sequence <= target.sequence
  ) {
    return 'stop'
  }
  if (index < 0) {
    holdHistory()
    return 'page'
  }
  issue({
    kind: 'rail',
    messageId: target.id,
    requestId: nextRequestId(),
    fromLink: true,
    offset: target.offset
  })
  return 'landed'
}
