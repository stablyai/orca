import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  requestNativeChatVoiceCallForCommand,
  takeNativeChatVoiceCallRequest
} from './native-chat-voice-call-events'

describe('/voice and /call typed in a composer', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { dispatchEvent: vi.fn() })
    vi.stubGlobal('CustomEvent', class {})
    takeNativeChatVoiceCallRequest('chat')
  })

  it("start the call of a chat's own composer", () => {
    expect(
      requestNativeChatVoiceCallForCommand({ sessionId: 'chat', voiceCalls: true }, '/call')
    ).toBe('started')
    expect(takeNativeChatVoiceCallRequest('chat')).toEqual({ sessionId: 'chat' })
  })

  it('are refused where no call can start, and start no other chat’s call', () => {
    // A bot group's composer names its first member's chat but has no call of its own.
    expect(requestNativeChatVoiceCallForCommand({ sessionId: 'chat' }, '/voice call')).toBe(
      'refused'
    )
    expect(takeNativeChatVoiceCallRequest('chat')).toBeNull()
  })

  it('leave any other text alone', () => {
    expect(requestNativeChatVoiceCallForCommand({ sessionId: 'chat' }, '/calls')).toBe('none')
  })
})
