// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotIncomingCall } from '../../../../../shared/bots/bot-voice-call'
import { BotIncomingCallHost } from './BotIncomingCallHost'

const mocks = vi.hoisted(() => {
  const state: {
    callBotRpc: ReturnType<typeof vi.fn>
    onIncoming: ((call: BotIncomingCall) => void) | null
    onEnded: ((callId: string) => void) | null
    onStart: ((start: { sessionId: string; greeting?: string }) => void) | null
    toastError: ReturnType<typeof vi.fn>
  } = {
    callBotRpc: vi.fn(),
    onIncoming: null,
    onEnded: null,
    onStart: null,
    toastError: vi.fn()
  }
  return state
})

vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: mocks.callBotRpc }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string, vars?: Record<string, string>) =>
    vars?.bot ? fallback.replace('{{bot}}', vars.bot) : fallback
}))
vi.mock('./bot-call-ring-tone', () => ({ startBotCallRingTone: () => () => {} }))
vi.mock('../BotAvatar', () => ({ CarriedBotAvatar: () => null }))
vi.mock('../../native-chat/voice-call/native-chat-voice-call-events', () => ({
  requestNativeChatVoiceCall: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

describe('BotIncomingCallHost', () => {
  beforeEach(() => {
    mocks.callBotRpc.mockReset()
    mocks.toastError.mockReset()
    mocks.onIncoming = null
    mocks.onEnded = null
    mocks.onStart = null
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        botCalls: {
          onIncoming: (cb: (call: BotIncomingCall) => void) => {
            mocks.onIncoming = cb
            return () => {}
          },
          onEnded: (cb: (callId: string) => void) => {
            mocks.onEnded = cb
            return () => {}
          },
          onStart: (cb: (start: { sessionId: string; greeting?: string }) => void) => {
            mocks.onStart = cb
            return () => {}
          }
        }
      }
    })
  })

  afterEach(() => cleanup())

  it('keeps retry controls active when declining fails before reaching the host', async () => {
    mocks.callBotRpc
      .mockRejectedValueOnce(new Error('transport down'))
      .mockResolvedValueOnce({ sessionId: null })

    render(<BotIncomingCallHost />)
    act(() => {
      mocks.onIncoming?.({
        callId: 'call-1',
        botId: 'bot-1',
        botName: 'Callbot',
        botAvatar: null,
        sessionId: 'chat-1'
      })
    })

    const decline = screen.getByRole('button', { name: 'Decline' })
    await act(async () => {
      fireEvent.click(decline)
    })
    // First attempt failed: the card stays visible and Decline can be clicked again.
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    })
    expect(mocks.callBotRpc).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  })
})
