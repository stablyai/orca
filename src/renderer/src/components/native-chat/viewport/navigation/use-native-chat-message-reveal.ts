import { useCallback, useLayoutEffect } from 'react'
import {
  useNativeChatMessageRevealAnswer,
  type NativeChatRevealMessage
} from '../../composer/reply/native-chat-reply-context'
import { nativeChatReplyRevealId } from '../../composer/reply/native-chat-reply-original'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

/** Answers a composer's "show the original" from the transcript. Any loaded message, not only a
 *  rail prompt: the window keeps its slot drawn until the jump lands. A known id that isn't loaded
 *  is unavailable; only a reply restored from sent text matches by words. */
export function useNativeChatMessageReveal({
  slots,
  scrollRef,
  subagentId,
  jumpToMessage
}: {
  slots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  subagentId: string | null
  jumpToMessage: (messageId: string) => void
}): void {
  const revealMessage = useCallback(
    (message: NativeChatRevealMessage, probe: boolean): string | null => {
      const found = nativeChatReplyRevealId(
        message,
        (messageId) => nativeChatSlotIndexOf(slots, messageId) >= 0,
        () => slots.flatMap((slot) => (slot.kind === 'message' ? [slot.message] : []))
      )
      if (found && !probe) {
        jumpToMessage(found)
      }
      return found
    },
    [jumpToMessage, slots]
  )
  // A subagent's view holds no conversation messages.
  useNativeChatMessageRevealAnswer(scrollRef, subagentId === null ? revealMessage : null)
  // Marks a subagent's view, whose rows offer no Reply; every render, as the scroller can mount late.
  useLayoutEffect(() => {
    scrollRef.current?.toggleAttribute('data-native-chat-subagent-view', subagentId !== null)
  })
}
