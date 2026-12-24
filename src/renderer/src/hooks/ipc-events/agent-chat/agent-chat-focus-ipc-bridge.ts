import { focusAgentChat } from '@/lib/agent-session/open/focus-agent-chat'

export function registerAgentChatFocusIpcBridge(unsubs: (() => void)[]): void {
  if (!window.api.ui.onFocusAgentChat) {
    return
  }
  unsubs.push(
    window.api.ui.onFocusAgentChat(({ requestId, ...target }) => {
      void focusAgentChat(target)
        .catch((error: unknown) => {
          console.error('Failed to focus agent chat:', error)
          return { focused: false, scrolledToMessage: false }
        })
        .then((result) => {
          window.api.ui.replyAgentChatFocus({ requestId, ...result })
        })
    })
  )
}
