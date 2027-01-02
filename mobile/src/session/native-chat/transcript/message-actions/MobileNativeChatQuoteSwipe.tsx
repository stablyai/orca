import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'

// The chat is drawn by the page; natively there is no DOM to drag (see the .web sibling).
export function MobileNativeChatQuoteSwipe(_props: { message: NativeChatMessage }): null {
  return null
}
