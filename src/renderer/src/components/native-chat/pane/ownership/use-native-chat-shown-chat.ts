import { useContext } from 'react'
import { NativeChatViewTabContext } from './native-chat-view-memory'

/** Names the chat a reused surface shows, so popups opened for one chat close when it shows another.
 *  Undefined on surfaces that never swap chats. */
export function useNativeChatShownChat(): string | undefined {
  const tab = useContext(NativeChatViewTabContext)
  return tab?.conversation === undefined ? undefined : JSON.stringify([tab.tabId, tab.conversation])
}
