import { useCallback, useLayoutEffect } from 'react'
import {
  useNativeChatMessageRevealAnswer,
  type NativeChatRevealMessage
} from '../../composer/reply/native-chat-reply-context'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

/** Answers a composer's "show the original" from the transcript. Any loaded message, not only a
 *  rail prompt: the window keeps its slot drawn until the jump lands. One that isn't loaded is
 *  unavailable. */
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
    ({ messageId }: NativeChatRevealMessage, probe: boolean): string | null => {
      if (!messageId || nativeChatSlotIndexOf(slots, messageId) < 0) {
        return null
      }
      if (!probe) {
        jumpToMessage(messageId)
      }
      return messageId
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
