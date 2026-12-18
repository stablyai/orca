export const NATIVE_CHAT_VOICE_CALL_START_EVENT = 'native-chat:voice-call-start'

export type NativeChatVoiceCallStartDetail = { sessionId: string; greeting?: string }

// Accepting a call opens the chat, which can mount after the request: the request waits for it.
const PENDING_REQUEST_TTL_MS = 10_000

let pending: { detail: NativeChatVoiceCallStartDetail; at: number } | null = null

export function requestNativeChatVoiceCall(detail: NativeChatVoiceCallStartDetail): void {
  pending = { detail, at: Date.now() }
  document.dispatchEvent(
    new CustomEvent<NativeChatVoiceCallStartDetail>(NATIVE_CHAT_VOICE_CALL_START_EVENT, { detail })
  )
}

const VOICE_CALL_COMMAND = /^\/(voice|call)(\s+call)?$/i

/** `/voice` and `/call` start the chat's call: the agent behind a chat cannot take them. */
export function requestNativeChatVoiceCallForCommand(sessionId: string, text: string): boolean {
  if (!VOICE_CALL_COMMAND.test(text.trim())) {
    return false
  }
  requestNativeChatVoiceCall({ sessionId })
  return true
}

/** The unexpired request for this chat, removed so a second pane on the same chat leaves it alone. */
export function takeNativeChatVoiceCallRequest(
  sessionId: string
): NativeChatVoiceCallStartDetail | null {
  if (!pending || pending.detail.sessionId !== sessionId) {
    return null
  }
  const { detail, at } = pending
  pending = null
  return Date.now() - at <= PENDING_REQUEST_TTL_MS ? detail : null
}
