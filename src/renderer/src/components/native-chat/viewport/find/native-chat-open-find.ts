import {
  writeNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'
import { create } from 'zustand'

export type NativeChatOpenFind = {
  query: string
  messageAnchor: string | number
  sourceSessionId: string
}

type TerminalFindTarget = NativeChatOpenFind & { paneKey: string }

export const useTerminalChatFindTarget = create<{ target: TerminalFindTarget | null }>()(() => ({
  target: null
}))

export function openTerminalChatFindAtMessage(paneKey: string, request: NativeChatOpenFind): void {
  useTerminalChatFindTarget.setState({ target: { ...request, paneKey } })
}

export function openNativeChatFindAtMessage(
  tab: NativeChatViewTab,
  request: NativeChatOpenFind
): void {
  writeNativeChatViewMemory(tab, 'find-query', request.query)
  writeNativeChatViewMemory(tab, 'find-search-result', request)
  writeNativeChatViewMemory(tab, 'find-open', true)
}
