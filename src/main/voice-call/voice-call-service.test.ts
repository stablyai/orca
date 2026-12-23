import { describe, expect, it } from 'vitest'
import type { VoiceCallEvent } from '../../shared/voice-call/voice-call-types'
import { VoiceCallService } from './voice-call-service'

describe('VoiceCallService', () => {
  it('rings inbound calls, activates on accept, and refuses terminal transitions', () => {
    let now = 1_000
    const service = new VoiceCallService(() => now)
    const events: VoiceCallEvent[] = []
    service.subscribe((event) => events.push(event))

    const { call } = service.start({
      direction: 'inbound',
      from: 'Engineering',
      title: 'Release check',
      message: 'Ready to ship?',
      target: { kind: 'session', sessionId: 'session-1', label: 'Release chat' }
    })
    expect(call.status).toBe('ringing')
    expect(call.answeredAt).toBeUndefined()
    expect(call.target?.sessionId).toBe('session-1')
    expect(events.map((event) => event.type)).toEqual(['voiceCallIncoming'])

    now = 2_000
    const accepted = service.answer(call.callId, 'accept')
    expect(accepted.call?.status).toBe('active')
    expect(accepted.call?.answeredAt).toBe(2_000)
    expect(events.at(-1)?.type).toBe('voiceCallUpdated')
    expect(service.answer(call.callId, 'accept').call).toBeNull()

    now = 3_000
    const ended = service.end(call.callId, 'done')
    expect(ended.call?.status).toBe('ended')
    expect(ended.call?.endReason).toBe('done')
    expect(ended.call?.endedAt).toBe(3_000)
    expect(events.at(-1)?.type).toBe('voiceCallEnded')
    expect(service.end(call.callId).call).toBeNull()
    expect(service.answer(call.callId, 'decline').call).toBeNull()
    expect(service.list({ includeEnded: true }).calls).toHaveLength(1)
    expect(service.list().calls).toHaveLength(0)
  })

  it('declines ringing calls and keeps a declined record in history', () => {
    const service = new VoiceCallService(() => 5_000)
    const { call } = service.start({ from: 'Bot' })
    const declined = service.answer(call.callId, 'decline', 'busy')
    expect(declined.call?.status).toBe('declined')
    expect(declined.call?.endReason).toBe('busy')
    expect(service.list({ callId: call.callId }).calls).toHaveLength(1)
    expect(service.list().calls).toHaveLength(0)
  })

  it('starts outbound calls active and ends a live call before starting another', () => {
    const service = new VoiceCallService(() => 10_000)
    const events: VoiceCallEvent[] = []
    service.subscribe((event) => events.push(event))

    const first = service.start({
      direction: 'outbound',
      from: 'You',
      sessionId: 'session-a',
      botName: 'Ranger'
    })
    expect(first.call.status).toBe('active')
    expect(first.call.answeredAt).toBe(10_000)
    expect(first.call.target).toEqual({
      kind: 'bot-chat',
      sessionId: 'session-a',
      botName: 'Ranger',
      label: 'Ranger'
    })

    const second = service.start({ direction: 'inbound', from: 'Bot' })
    expect(second.call.status).toBe('ringing')
    expect(events.map((event) => event.type)).toEqual([
      'voiceCallUpdated',
      'voiceCallEnded',
      'voiceCallIncoming'
    ])
    expect(events[1]?.call.callId).toBe(first.call.callId)
    expect(events[1]?.call.endReason).toBe('replaced')
    expect(service.list().calls.map((call) => call.callId)).toEqual([second.call.callId])
  })
})
