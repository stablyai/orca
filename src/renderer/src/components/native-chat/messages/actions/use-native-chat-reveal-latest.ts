import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store'
import { hasAskAnswer } from '../../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import { nativeChatScrollsToLatestOnSend } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { nativeChatSlotCopyText } from './native-chat-message-copy-text'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatInteractiveSend } from '../../session/terminal/send/use-native-chat-interactive-send'
import type { NativeChatReplyBot } from '../../composer/reply/native-chat-reply-context'

/** Answers and approval choices reveal at the press; Stop and dismissing a prompt do not. */
export function useNativeChatInteractiveSendReveal(
  {
    sendAnswer,
    sendRaw,
    sendRawVerified,
    cancelPending,
    cancelAsk,
    cancel
  }: NativeChatInteractiveSend,
  targetPtyId: string | null,
  revealLatest: () => void
): NativeChatInteractiveSend {
  return useMemo<NativeChatInteractiveSend>(
    () => ({
      // Only actual writes reveal; missing PTYs and empty answers write nothing.
      sendAnswer: (prompt, selections, onDeliverySettled) => {
        if (targetPtyId && hasAskAnswer(prompt, selections)) {
          revealLatest()
        }
        return sendAnswer(prompt, selections, onDeliverySettled)
      },
      sendRaw,
      sendRawVerified: (raw, requireStartupDialog) => {
        if (targetPtyId) {
          revealLatest()
        }
        return sendRawVerified(raw, requireStartupDialog)
      },
      cancelPending,
      cancelAsk,
      cancel
    }),
    [
      cancel,
      cancelAsk,
      cancelPending,
      revealLatest,
      sendAnswer,
      sendRaw,
      sendRawVerified,
      targetPtyId
    ]
  )
}

const NATIVE_CHAT_MESSAGE_LOCATE_MAX_PAGES = 10

export type NativeChatMessageListHandle = {
  /** After the reader's own send, follow the latest; with that setting off, only for a reader at the end. */
  revealLatest: (readerWasAtEnd?: boolean) => void
  readerAtEnd: () => boolean
  /** Bring a find match into view, clear of the find bar; the reader stops following the latest. */
  revealFindMatch: (match: Range, bar: DOMRectReadOnly | null, align?: 'center') => void
  /** Scroll a loaded message's row into the drawn window, for Find to pick its match there. */
  revealFindRow: (messageId: string, onFailed?: () => void) => AbortSignal | void
  /** Scroll a message row into view, paging bounded older history if needed (e.g. saved annotations). */
  revealMessageRow?: (messageId: string, onFailed?: () => void) => AbortSignal | void
  /** Abort any pending history or rail navigation so late pages do not pull the reader away. */
  cancelNavigation?: () => void
  /** What the row drawing this message copies from its Copy button; null when none draws it. */
  messageCopyText: (messageId: string) => string | null
  /** The group member who wrote this message, whom a Reply to it addresses. */
  messageReplyBot?: (messageId: string) => NativeChatReplyBot | null
}

/** This pane's own transcript; an unmounted pane's reveal reaches nothing, a hidden one's waits until shown. */
export function useNativeChatRevealLatest(): {
  messageListRef: React.RefObject<NativeChatMessageListHandle | null>
  revealLatest: () => void
  captureRevealLatest: () => () => void
} {
  const messageListRef = useRef<NativeChatMessageListHandle>(null)
  const pendingRevealRef = useRef<{ readerWasAtEnd?: boolean } | null>(null)
  const reveal = useCallback((readerWasAtEnd?: boolean) => {
    const messageList = messageListRef.current
    if (!messageList) {
      pendingRevealRef.current = { readerWasAtEnd }
      return
    }
    try {
      messageList.revealLatest(readerWasAtEnd)
    } catch (error) {
      // Navigation never stops the send that asked for it.
      console.error('Could not reveal the submitted chat content', error)
    }
  }, [])
  // Why: a chat hidden by Activity detaches its transcript, so a send it accepts meanwhile reveals once shown.
  useLayoutEffect(() => {
    const pending = pendingRevealRef.current
    pendingRevealRef.current = null
    if (pending) {
      reveal(pending.readerWasAtEnd)
    }
    return () => {
      pendingRevealRef.current = null
    }
  }, [reveal])
  const revealLatest = useCallback(() => reveal(), [reveal])
  // A reveal that waits for the host reads the reader at the press, before the send's echo moves the end.
  const captureRevealLatest = useCallback(() => {
    const readerWasAtEnd = messageListRef.current?.readerAtEnd()
    return () => reveal(readerWasAtEnd)
  }, [reveal])
  return { messageListRef, revealLatest, captureRevealLatest }
}

/** Own sends follow the latest; with that setting off, only a reader who was at the end does. */
export function useNativeChatMessageListHandle(
  ref: React.Ref<NativeChatMessageListHandle> | undefined,
  {
    readerAtEnd,
    navigation,
    scrollToBottom,
    onSent,
    revealFindMatch,
    slots
  }: Pick<NativeChatMessageListHandle, 'readerAtEnd' | 'revealFindMatch'> & {
    /** `returnToLive` is set while an older window shows: a send goes back to the live tail. */
    navigation: {
      beginNavigation: () => void
      revealItem: (
        messageId: string,
        onFailed?: () => void,
        maxPages?: number
      ) => AbortSignal | void
      returnToLive?: () => void
    }
    scrollToBottom: (reason: 'send') => void
    /** The reader answered, whether or not the view moves. */
    onSent: () => void
    slots: readonly NativeChatTranscriptSlot[]
  }
): void {
  const { beginNavigation, revealItem, returnToLive } = navigation
  const revealLatest = useCallback(
    (readerWasAtEnd = readerAtEnd()) => {
      returnToLive?.()
      onSent()
      if (!nativeChatScrollsToLatestOnSend(useAppStore.getState().settings) && !readerWasAtEnd) {
        return
      }
      beginNavigation()
      scrollToBottom('send')
    },
    [beginNavigation, onSent, readerAtEnd, returnToLive, scrollToBottom]
  )
  useImperativeHandle(
    ref,
    () => ({
      revealLatest,
      readerAtEnd,
      revealFindMatch,
      revealFindRow: (messageId, onFailed) => revealItem(messageId, onFailed, 0),
      revealMessageRow: (messageId, onFailed) =>
        revealItem(messageId, onFailed, NATIVE_CHAT_MESSAGE_LOCATE_MAX_PAGES),
      cancelNavigation: beginNavigation,
      messageCopyText: (messageId) => nativeChatSlotCopyText(slots, messageId)
    }),
    [beginNavigation, readerAtEnd, revealLatest, revealFindMatch, revealItem, slots]
  )
}
