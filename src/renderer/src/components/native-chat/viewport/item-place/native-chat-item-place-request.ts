// An item picked in one chat's list and to be found in another: that chat goes to it once it has drawn it.
import { useEffect } from 'react'
import { create } from 'zustand'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import type { NativeChatItemMention } from '../../conversation/slots/native-chat-item-runs'
import { isNativeChatItemMentionOf } from './native-chat-bot-chat-items'

/** Past this the reader has moved on, and a jump would take them from what they read. */
const EXPIRES_MS = 15_000

type ItemPlaceRequest = { sessionId: string; uid: string; number: number; askedAt: number }

const useItemPlaceRequest = create<{ request: ItemPlaceRequest | null }>()(() => ({
  request: null
}))

export function requestNativeChatItemPlace(request: Omit<ItemPlaceRequest, 'askedAt'>): void {
  useItemPlaceRequest.setState({ request: { ...request, askedAt: Date.now() } })
}

export function useNativeChatItemPlaceRequest(
  sessionId: string | null,
  mentions: readonly NativeChatItemMention[],
  goTo: ((run: NativeChatItemMention['run']) => void) | undefined
): void {
  const request = useItemPlaceRequest(({ request: asked }) =>
    asked?.sessionId === sessionId ? asked : null
  )
  // Opening a chat first takes it to its newest output.
  const landing = useBotLinkItemTarget(({ target }) => target?.sessionId === sessionId)
  useEffect(() => {
    if (!request || landing || !goTo) {
      return
    }
    const found = mentions.find(({ item }) => isNativeChatItemMentionOf(item, request))
    if (Date.now() - request.askedAt > EXPIRES_MS) {
      useItemPlaceRequest.setState({ request: null })
    } else if (found) {
      useItemPlaceRequest.setState({ request: null })
      goTo(found.run)
    }
  }, [request, landing, goTo, mentions])
}
