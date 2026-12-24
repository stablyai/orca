import { describe, expect, it, vi } from 'vitest'

const { fetchAudio } = vi.hoisted(() => ({ fetchAudio: vi.fn() }))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: fetchAudio }) }))
vi.mock('./voice-team-policy', () => ({ assertTeamAllowsCloudVoice: () => {} }))

import {
  OPEN_MIC_PROVIDER_CHANGED_ERROR,
  OpenMicCloudSession,
  recipientForCall
} from './stt-open-mic-cloud-session'
import type { SttEvent } from './stt-service'

describe('OpenMicCloudSession', () => {
  it('uploads no speech to a provider other than the one the call started with', async () => {
    const started = {
      url: 'https://speech.one.test/v1/audio/transcriptions',
      model: 'transcribe-a',
      apiKey: 'key',
      label: 'speech.one.test'
    }
    const events: SttEvent[] = []
    const session = new OpenMicCloudSession(
      async () => ({ ...started, url: 'https://speech.two.test/v1/audio/transcriptions' }),
      started,
      undefined,
      [],
      () => (event) => events.push(event)
    )
    const speech = Float32Array.from({ length: 16_000 }, (_, i) => 0.4 * Math.sin(i / 8))

    session.feedAudio(speech, 16_000)
    await session.finish()

    expect(fetchAudio).not.toHaveBeenCalled()
    expect(events).toContainEqual({ type: 'error', error: OPEN_MIC_PROVIDER_CHANGED_ERROR })
  })

  it('refuses a later session of the same call once the provider changed', () => {
    const kept = new Map()
    const one = { url: 'https://speech.one.test/v1/audio/transcriptions', model: 'transcribe-a' }
    const two = { ...one, url: 'https://speech.two.test/v1/audio/transcriptions' }

    expect(recipientForCall(kept, 'call-1', one)).toEqual(one)
    expect(() => recipientForCall(kept, 'call-1', two)).toThrow(OPEN_MIC_PROVIDER_CHANGED_ERROR)
    expect(recipientForCall(kept, 'call-2', two)).toEqual(two)
  })
})
