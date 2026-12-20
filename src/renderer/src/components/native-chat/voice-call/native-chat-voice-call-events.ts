export const NATIVE_CHAT_VOICE_CALL_START_EVENT = 'native-chat:voice-call-start'

export type NativeChatVoiceCallStartDetail = { sessionId: string; greeting?: string }

// Accepting a call opens the chat, which can mount after the request: the request waits for it.
const PENDING_REQUEST_TTL_MS = 10_000

// One per chat: a call accepted for another chat leaves this one's request waiting.
const pending = new Map<string, { detail: NativeChatVoiceCallStartDetail; at: number }>()

export function requestNativeChatVoiceCall(detail: NativeChatVoiceCallStartDetail): void {
  const now = Date.now()
  // A chat that never opened never takes its request: it goes with the next one made.
  for (const [sessionId, request] of pending) {
    if (now - request.at > PENDING_REQUEST_TTL_MS) {
      pending.delete(sessionId)
    }
  }
  pending.set(detail.sessionId, { detail, at: now })
  document.dispatchEvent(
    new CustomEvent<NativeChatVoiceCallStartDetail>(NATIVE_CHAT_VOICE_CALL_START_EVENT, { detail })
  )
}

const VOICE_CALL_COMMAND = /^\/(voice|call)(\s+call)?$/i

/** `/voice` or `/call`, typed alone: the chat's call, never a message (and never quoted in a reply). */
export function isNativeChatVoiceCallCommand(text: string): boolean {
  return VOICE_CALL_COMMAND.test(text.trim())
}

/** `/voice` and `/call` start the chat's call: the agent behind a chat cannot take them. Only a
 *  surface with its own call starts one ('started'); elsewhere, a bot group's composer, they are
 *  refused ('refused') and the draft stays. 'none' for any other text. */
export function requestNativeChatVoiceCallForCommand(
  surface: { sessionId: string; voiceCalls?: boolean },
  text: string
): 'none' | 'started' | 'refused' {
  if (!isNativeChatVoiceCallCommand(text)) {
    return 'none'
  }
  if (!surface.voiceCalls) {
    return 'refused'
  }
  requestNativeChatVoiceCall({ sessionId: surface.sessionId })
  return 'started'
}

/** The unexpired request for this chat, removed so a second pane on the same chat leaves it alone. */
export function takeNativeChatVoiceCallRequest(
  sessionId: string
): NativeChatVoiceCallStartDetail | null {
  const request = pending.get(sessionId)
  if (!request) {
    return null
  }
  pending.delete(sessionId)
  return Date.now() - request.at <= PENDING_REQUEST_TTL_MS ? request.detail : null
}
