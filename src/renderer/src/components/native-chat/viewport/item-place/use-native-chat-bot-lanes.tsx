// What drawing a bot's chat in two lanes adds to its message list: the held card header, the item
// switcher, and the mark its stylesheet lays the pane out by.
import { useCallback, useLayoutEffect, useMemo, type ReactNode } from 'react'
import { stageBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { BotChatIdentity } from '@/components/bots/chats/use-bot-chat-identity'
import { nativeChatItemRuns } from '../../conversation/slots/native-chat-item-runs'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatNavigationRequest } from '../navigation/use-native-chat-navigation-request'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'
import { NativeChatHeldItemHeader } from './NativeChatHeldItemHeader'
import { NativeChatItemSwitcher } from './NativeChatItemSwitcher'
import { nativeChatTranscriptTopClearance } from './native-chat-transcript-top'
import { hasOpenNativeChatItem } from './native-chat-bot-chat-items'
import { useNativeChatBotItemsRead } from './use-native-chat-bot-chat-items'
import './native-chat-bot-lanes.css'

export function useNativeChatBotLanes(
  enabled: boolean,
  {
    bot,
    scrollRef,
    slots,
    virtualItems,
    request,
    beginNavigation,
    readerLeavesEnd
  }: {
    bot: BotChatIdentity | null | undefined
    scrollRef: React.RefObject<HTMLDivElement | null>
    slots: readonly NativeChatTranscriptSlot[]
    virtualItems: NativeChatTranscriptWindow['virtualItems']
    request: Pick<NativeChatNavigationRequest, 'issue' | 'nextRequestId'>
    beginNavigation: () => void
    readerLeavesEnd: () => void
  }
): {
  /** `count`: the chat has items its transcript shows nothing of. */
  root: { 'data-native-chat-bot-lanes'?: '' | 'items' | 'count' }
  heldHeader: ReactNode
  switcher: ReactNode
} {
  // Streamed words change no run, so runs hold while a reply grows.
  const laidOut = stageBesideStreamedText(slots)
  const runs = useMemo(() => (enabled ? nativeChatItemRuns(laidOut) : []), [enabled, laidOut])
  const shown = runs.some(({ items }) => items.length > 0)
  const read = useNativeChatBotItemsRead(enabled)
  // The message box is laid out by it too, and only the chat's root holds both.
  useLayoutEffect(() => {
    const chat = scrollRef.current?.closest('.native-chat-appearance')
    if (!enabled || !chat) {
      return
    }
    chat.setAttribute('data-native-chat-bot-chat', '')
    return () => chat.removeAttribute('data-native-chat-bot-chat')
  }, [enabled, scrollRef])
  const { issue, nextRequestId } = request
  const goToCard = useCallback(
    (messageId: string) => {
      const top = scrollRef.current ? nativeChatTranscriptTopClearance(scrollRef.current) : 0
      beginNavigation()
      readerLeavesEnd()
      issue({
        kind: 'rail',
        messageId,
        requestId: nextRequestId(),
        highlight: true,
        offset: -top
      })
    },
    [beginNavigation, issue, nextRequestId, readerLeavesEnd, scrollRef]
  )
  if (!enabled) {
    return { root: {}, heldHeader: null, switcher: null }
  }
  const heldHeader = (
    <NativeChatHeldItemHeader
      bot={bot}
      scrollRef={scrollRef}
      slots={slots}
      virtualItems={virtualItems}
    />
  )
  if (
    !shown &&
    !hasOpenNativeChatItem(read.list, read.sessionId, read.bot?.chatSessionId ?? null)
  ) {
    return { root: { 'data-native-chat-bot-lanes': '' }, heldHeader, switcher: null }
  }
  return {
    root: { 'data-native-chat-bot-lanes': shown ? 'items' : 'count' },
    heldHeader,
    switcher: (
      <NativeChatItemSwitcher
        scrollRef={scrollRef}
        runs={runs}
        read={read}
        virtualItems={virtualItems}
        onGo={goToCard}
      />
    )
  }
}
