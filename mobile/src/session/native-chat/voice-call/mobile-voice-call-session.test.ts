import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  createMobileVoiceCallSession,
  END_OF_TURN_MS,
  type MobileVoiceCallEnd,
  type MobileVoiceCallState
} from './mobile-voice-call-session'

const row = (id: string, role: 'user' | 'assistant', text: string): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript'
})

function startCall({ micBusy = false } = {}) {
  let micFreed: () => void = () => {}
  const sent: string[] = []
  const spoken: string[] = []
  let sink: { deliver: (text: string) => Promise<boolean> } | null = null
  let mics = 0
  let heardAt = 0
  let finishSpeaking: (how: MobileVoiceCallEnd) => void = () => {}
  let state: MobileVoiceCallState = { phase: 'off', muted: false }
  const session = createMobileVoiceCallSession({
    whenMicFree: (ready) => {
      if (micBusy) {
        micFreed = ready
      } else {
        ready()
      }
      return () => {
        micFreed = () => {}
      }
    },
    listen: (next) => {
      sink = next
      mics++
      return true
    },
    finishListening: () => sink?.deliver('what broke'),
    cancelListening: () => {},
    lastSpeechAt: () => heardAt,
    send: async (text) => {
      sent.push(text)
      return true
    },
    speak: (id, markdown) => {
      spoken.push(`${id}: ${markdown}`)
      return new Promise((resolve) => {
        finishSpeaking = resolve
      })
    },
    stopSpeaking: () => {},
    onChange: (next) => {
      state = next
    }
  })
  return {
    session,
    sent,
    spoken,
    mics: () => mics,
    freeMic: () => micFreed(),
    deliver: (text: string) => sink!.deliver(text),
    say: async () => {
      heardAt = Date.now()
      await vi.advanceTimersByTimeAsync(END_OF_TURN_MS + 500)
    },
    deliverAgain: () => sink?.deliver('what broke'),
    state: () => state,
    finishSpeaking: async (how: MobileVoiceCallEnd = 'ended') => {
      finishSpeaking(how)
      await vi.advanceTimersByTimeAsync(1000)
    }
  }
}

describe('mobile voice call session', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const earlier = [row('u0', 'user', 'hello'), row('a0', 'assistant', 'Old answer')]

  it('goes back to listening, and says so, when the reply cannot be spoken', async () => {
    const call = startCall()
    call.session.update(earlier, false)
    call.session.start()
    await call.say()
    call.session.update(
      [...earlier, row('u1', 'user', 'what broke'), row('a1', 'assistant', 'The build.')],
      false
    )
    await vi.advanceTimersByTimeAsync(1000)
    await call.finishSpeaking('failed')
    expect(call.state()).toMatchObject({ phase: 'listening', muted: false, unspoken: true })
    expect(call.mics()).toBe(2)
  })

  it('sends a turn once, reads only the reply to it, then listens again', async () => {
    const call = startCall()
    call.session.update(earlier, false)
    call.session.start()
    await call.say()
    call.deliverAgain()
    expect(call.sent).toEqual(['what broke'])

    // Another sender's message and its answer land first.
    const other = [
      ...earlier,
      row('u1', 'user', 'mail from a bot'),
      row('a1', 'assistant', 'Noted')
    ]
    call.session.update(other, false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(call.spoken).toEqual([])

    const mine = [...other, row('u2', 'user', 'what broke'), row('a2', 'assistant', 'Looking')]
    call.session.update(mine, true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(call.spoken).toEqual([])

    call.session.update([...mine, row('a3', 'assistant', 'The build')], false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(call.spoken).toEqual(['a3: Looking\n\nThe build'])
    // The mic stays closed while the reply is read.
    expect(call.mics()).toBe(1)

    await call.finishSpeaking()
    expect(call.mics()).toBe(2)
  })

  it('neither speaks nor reopens the mic once ended', async () => {
    const call = startCall()
    call.session.update(earlier, false)
    call.session.start()
    await call.say()
    call.session.end()
    call.session.update(
      [...earlier, row('u1', 'user', 'what broke'), row('a1', 'assistant', 'The build')],
      false
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(call.spoken).toEqual([])
    expect(call.mics()).toBe(1)
  })

  it('opens its mic only once another dictation has finished, and not after being ended', async () => {
    const call = startCall({ micBusy: true })
    call.session.start()
    // The other dictation's speech and pause are not this call's turn.
    await call.say()
    expect(call.mics()).toBe(0)
    call.freeMic()
    expect(call.mics()).toBe(1)
    expect(call.sent).toEqual([])

    const ended = startCall({ micBusy: true })
    ended.session.start()
    ended.session.end()
    ended.freeMic()
    expect(ended.mics()).toBe(0)
  })

  it('refuses words that arrive after the call stopped waiting, so they stay a draft', async () => {
    const call = startCall()
    call.session.start()
    call.session.toggleMute()
    await expect(call.deliver('said too late')).resolves.toBe(false)
    expect(call.sent).toEqual([])
  })
})
