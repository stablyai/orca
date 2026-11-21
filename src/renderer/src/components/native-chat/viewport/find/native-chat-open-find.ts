import {
  writeNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'

export type NativeChatOpenFind = {
  query: string
  messageAnchor: string | number
  sourceSessionId: string
}

export function openNativeChatFindAtMessage(
  tab: NativeChatViewTab,
  request: NativeChatOpenFind
): void {
  writeNativeChatViewMemory(tab, 'find-query', request.query)
  writeNativeChatViewMemory(tab, 'find-search-result', request)
  writeNativeChatViewMemory(tab, 'find-open', true)
}
