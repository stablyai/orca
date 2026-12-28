import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatRepliedMessageId,
  type NativeChatSentQuote
} from '../../composer/reply/native-chat-replied-message'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type {
  HistoryJumpResult,
  NativeChatHistoryJumpStep,
  NativeChatHistoryJumpTarget
} from './use-native-chat-history-jump'

/** Older pages read for a quoted message before saying it wasn't found. */
const QUOTED_MESSAGE_MAX_PAGES = 20

/** A quote lands once the message it was taken from has a slot. */
export function nativeChatQuotedJumpStep(
  sent: NativeChatSentQuote,
  transcript: {
    conversation: readonly NativeChatMessage[]
    slots: readonly NativeChatTranscriptSlot[]
    expandFoldedItem?: (itemId: string) => boolean
    holdHistory: () => void
  },
  land: (messageId: string) => void
): ReturnType<NativeChatHistoryJumpStep> {
  const id = nativeChatRepliedMessageId(transcript.conversation, sent)
  if (id === null) {
    transcript.holdHistory()
    return 'page'
  }
  if (transcript.expandFoldedItem?.(id)) {
    return 'unfolding'
  }
  if (nativeChatSlotIndexOf(transcript.slots, id) < 0) {
    return 'stop'
  }
  land(id)
  return 'landed'
}

export function useNativeChatShowQuoted({
  beginNavigation,
  startHistoryJump,
  readerAtEnd,
  releaseHistory
}: {
  beginNavigation: () => void
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  readerAtEnd: () => boolean
  releaseHistory: () => void
}): (sent: NativeChatSentQuote, options: { focus: boolean }) => void {
  return useCallback(
    (sent, { focus }) => {
      beginNavigation()
      startHistoryJump(
        { kind: 'quoted', sent, focus, budget: { pages: QUOTED_MESSAGE_MAX_PAGES } },
        (result) => {
          if (result === 'missing' || result === 'failed' || result === 'budget-exhausted') {
            // A reader scrolled up keeps the pages they are on.
            if (readerAtEnd()) {
              releaseHistory()
            }
            toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
          }
        }
      )
    },
    [beginNavigation, readerAtEnd, releaseHistory, startHistoryJump]
  )
}
