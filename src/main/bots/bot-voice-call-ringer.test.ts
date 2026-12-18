import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_CALL_RING_MS } from '../../shared/bots/bot-voice-call'
import { BotCallRinger } from './bot-voice-call-ringer'

describe('BotCallRinger', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('rings each bot at most once a minute', () => {
    const ringer = new BotCallRinger()
    expect(ringer.reserve('a', 0)).toBe(true)
    expect(ringer.reserve('a', 59_999)).toBe(false)
    expect(ringer.reserve('b', 59_999)).toBe(true)
    expect(ringer.reserve('a', 60_000)).toBe(true)
    expect(ringer.reserve('a', 60_001)).toBe(false)
  })

  it('settles a call with its first answer only', async () => {
    const ringer = new BotCallRinger()
    const outcome = ringer.ring({ callId: 'c', botId: 'a', sessionId: 's' })
    expect(ringer.answer('c', 'accepted')).toEqual({ botId: 'a', sessionId: 's' })
    expect(ringer.answer('c', 'declined')).toBeNull()
    await expect(outcome).resolves.toBe('accepted')
  })

  it('counts a call no window answers as missed', async () => {
    vi.useFakeTimers()
    const ringer = new BotCallRinger()
    const outcome = ringer.ring({ callId: 'c', botId: 'a', sessionId: 's' })
    await vi.advanceTimersByTimeAsync(BOT_CALL_RING_MS - 1)
    const late = ringer.ring({ callId: 'd', botId: 'b', sessionId: 't' })
    await vi.advanceTimersByTimeAsync(1)
    // Missed at the ring's own deadline, not later; a later call keeps ringing.
    await expect(outcome).resolves.toBe('missed')
    expect(ringer.answer('c', 'accepted')).toBeNull()
    expect(ringer.answer('d', 'declined')).toEqual({ botId: 'b', sessionId: 't' })
    await expect(late).resolves.toBe('declined')
  })
})
