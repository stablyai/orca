import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  requestNativeChatVoiceCall,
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

describe('a call accepted before its chat is shown', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { dispatchEvent: vi.fn() })
    vi.stubGlobal('CustomEvent', class {})
    vi.useRealTimers()
    takeNativeChatVoiceCallRequest('chat')
    takeNativeChatVoiceCallRequest('other')
  })

  it('waits for its own chat when another chat’s call is accepted meanwhile', () => {
    requestNativeChatVoiceCall({ sessionId: 'chat', greeting: 'Build is green.' })
    requestNativeChatVoiceCall({ sessionId: 'other' })
    expect(takeNativeChatVoiceCallRequest('chat')).toEqual({
      sessionId: 'chat',
      greeting: 'Build is green.'
    })
    expect(takeNativeChatVoiceCallRequest('other')).toEqual({ sessionId: 'other' })
    // Taken once: a second pane on the same chat starts no second call.
    expect(takeNativeChatVoiceCallRequest('chat')).toBeNull()
  })

  it('is dropped once its chat took too long to show', () => {
    vi.useFakeTimers()
    requestNativeChatVoiceCall({ sessionId: 'chat' })
    vi.advanceTimersByTime(10_001)
    // Expired, it starts nothing, and a later chat's request is still its own.
    requestNativeChatVoiceCall({ sessionId: 'other' })
    expect(takeNativeChatVoiceCallRequest('chat')).toBeNull()
    expect(takeNativeChatVoiceCallRequest('other')).toEqual({ sessionId: 'other' })
    vi.useRealTimers()
  })
})
