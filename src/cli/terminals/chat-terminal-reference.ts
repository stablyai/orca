import {
  CHAT_PANE_ADDRESS_PREFIX,
  chatPaneKeySessionId
} from '../../shared/agent-session/view/chat-pane-address'

/** The chat session a `--terminal` value names by its pane address (`structured-agent-session-<id>`,
 *  with or without its `:<leaf>`), or null for anything else. */
export function chatSessionOfTerminalReference(reference: string | undefined): string | null {
  const value = reference?.trim()
  if (!value?.startsWith(CHAT_PANE_ADDRESS_PREFIX)) {
    return null
  }
  if (value.includes(':')) {
    return chatPaneKeySessionId(value)
  }
  const sessionId = value.slice(CHAT_PANE_ADDRESS_PREFIX.length)
  return sessionId.length > 0 ? sessionId : null
}
