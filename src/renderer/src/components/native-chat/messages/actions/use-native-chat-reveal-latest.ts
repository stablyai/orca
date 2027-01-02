import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store'
import { nativeChatScrollsToLatestOnSend } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { nativeChatSlotCopyText } from './native-chat-message-copy-text'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatInteractiveSend } from '../../session/terminal/send/use-native-chat-interactive-send'
import type { NativeChatReplyBot } from '../../composer/reply/native-chat-reply-context'

/** Only verified answers and choices can move the transcript. */
export function useNativeChatInteractiveSendReveal(
  { sendAnswer, sendRaw, sendChoice, cancelPending, cancelAsk, cancel }: NativeChatInteractiveSend,
  targetPtyId: string | null,
  captureRevealLatest: () => () => void
): NativeChatInteractiveSend {
  return useMemo<NativeChatInteractiveSend>(
    () => ({
      sendAnswer: (prompt, selections, onDeliverySettled) => {
        const reveal = targetPtyId && captureRevealLatest()
        return sendAnswer(prompt, selections, (delivered) => {
          onDeliverySettled?.(delivered)
          if (delivered === true && reveal) {
            reveal()
          }
        })
      },
      sendRaw,
      sendChoice: async (raw, requireStartupDialog) => {
        const reveal = targetPtyId && captureRevealLatest()
        const sent = await sendChoice(raw, requireStartupDialog)
        if (sent && reveal) {
          reveal()
        }
        return sent
      },
      cancelPending,
      cancelAsk,
      cancel
    }),
    [
      cancel,
      cancelAsk,
      cancelPending,
      captureRevealLatest,
      sendAnswer,
      sendRaw,
      sendChoice,
      targetPtyId
    ]
  )
}

export type NativeChatMessageListHandle = {
  /** After the reader's own send, follow the latest; with that setting off, only for a reader at the end. */
  revealLatest: (readerWasAtEnd?: boolean) => void
  readerAtEnd: () => boolean
  navigationToken: () => symbol
  /** Bring a find match into view, clear of the find bar; the reader stops following the latest. */
  revealFindMatch: (match: Range, bar: DOMRectReadOnly | null) => void
  /** Scroll a loaded message's row into the drawn window, for Find to pick its match there. */
  revealFindRow: (messageId: string, onFailed?: () => void) => void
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
  const pendingRevealRef = useRef<{ readerWasAtEnd?: boolean; token?: symbol } | null>(null)
  const reveal = useCallback((readerWasAtEnd?: boolean, token?: symbol) => {
    const messageList = messageListRef.current
    if (!messageList) {
      pendingRevealRef.current = { readerWasAtEnd, token }
      return
    }
    try {
      if (token === undefined || token === messageList.navigationToken()) {
        messageList.revealLatest(readerWasAtEnd)
      }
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
      reveal(pending.readerWasAtEnd, pending.token)
    }
    return () => {
      pendingRevealRef.current = null
    }
  }, [reveal])
  const revealLatest = useCallback(() => reveal(), [reveal])
  // A reveal that waits for the host reads the reader at the press, before the send's echo moves the end.
  const captureRevealLatest = useCallback(() => {
    const list = messageListRef.current
    // No mounted reader means there is no navigation token to guard a delayed reveal.
    if (!list) {
      return () => {}
    }
    const readerWasAtEnd = list.readerAtEnd()
    const token = list.navigationToken()
    return () => reveal(readerWasAtEnd, token)
  }, [reveal])
  return { messageListRef, revealLatest, captureRevealLatest }
}

/** Own sends follow the latest; with that setting off, only a reader who was at the end does. */
export function useNativeChatMessageListHandle(
  ref: React.Ref<NativeChatMessageListHandle> | undefined,
  {
    readerAtEnd,
    readerNavigationToken,
    navigation,
    scrollToBottom,
    onSent,
    revealFindMatch,
    slots
  }: Pick<NativeChatMessageListHandle, 'readerAtEnd' | 'revealFindMatch'> & {
    readerNavigationToken: () => symbol
    /** `returnToLive` is set while an older window shows: a send goes back to the live tail. */
    navigation: {
      beginNavigation: () => void
      navigationToken: () => symbol
      revealItem: NativeChatMessageListHandle['revealFindRow']
      returnToLive?: () => void
    }
    scrollToBottom: (reason: 'send') => void
    /** The reader answered, whether or not the view moves. */
    onSent: () => void
    slots: readonly NativeChatTranscriptSlot[]
  }
): void {
  const { beginNavigation, revealItem, returnToLive } = navigation
  const navigationToken = useCombinedNavigationToken(
    navigation.navigationToken,
    readerNavigationToken
  )
  const revealLatest = useCallback(
    (readerWasAtEnd = readerAtEnd()) => {
      onSent()
      if (
        !nativeChatScrollsToLatestOnSend(useAppStore.getState().settings) &&
        (!readerWasAtEnd || returnToLive)
      ) {
        return
      }
      returnToLive?.()
      beginNavigation()
      scrollToBottom('send')
    },
    [beginNavigation, onSent, readerAtEnd, returnToLive, scrollToBottom]
  )
  useImperativeHandle(
    ref,
    () => ({
      revealLatest,
      navigationToken,
      readerAtEnd,
      revealFindMatch,
      revealFindRow: revealItem,
      messageCopyText: (messageId) => nativeChatSlotCopyText(slots, messageId)
    }),
    [navigationToken, readerAtEnd, revealLatest, revealFindMatch, revealItem, slots]
  )
}

function useCombinedNavigationToken(navigation: () => symbol, reader: () => symbol): () => symbol {
  const last = useRef<{ navigation?: symbol; reader?: symbol; token: symbol }>({ token: Symbol() })
  return useCallback(() => {
    const currentNavigation = navigation()
    const currentReader = reader()
    if (last.current.navigation !== currentNavigation || last.current.reader !== currentReader) {
      last.current = { navigation: currentNavigation, reader: currentReader, token: Symbol() }
    }
    return last.current.token
  }, [navigation, reader])
}
