// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionGeminiLiveEvent } from '../../../../../shared/agent-session/gemini-live-voice'
import { float32ToPcm16Base64, pcm16Base64ToFloat32 } from './gemini-live-pcm-audio'
import { GeminiLiveVoiceCall } from './gemini-live-voice-call'
import { FakeVoiceTrack, fakeVoiceStream } from './codex-voice-call.test-fixture'

describe('Gemini Live PCM codec and renderer call lifecycle', () => {
  it('round-trips Float32 samples through 16-bit little-endian PCM base64 within quantization tolerance', () => {
    const input = new Float32Array([-1, -0.5, 0, 0.25, 0.5, 1])
    const encoded = float32ToPcm16Base64(input)
    const decoded = pcm16Base64ToFloat32(encoded)
    expect(decoded.length).toBe(input.length)
    for (let i = 0; i < input.length; i += 1) {
      expect(Math.abs(decoded[i] - input[i])).toBeLessThan(0.001)
    }
  })

  it('streams PCM, mutes cleanly with audioStreamEnd, flushes playback on interrupted, and tears down on stop', async () => {
    const track = new FakeVoiceTrack()
    const sentAudio: string[] = []
    let streamEndCount = 0
    let unsubscribed = false
    let captureStopped = false
    let playerInterrupted = 0
    let playerStopped = false
    const playedChunks: string[] = []
    let emitHostEvent: ((event: AgentSessionGeminiLiveEvent) => void) | null = null
    let emitCapturedChunk: ((pcm: string) => void) | null = null
    let setPlaying: ((playing: boolean) => void) | null = null
    const states: string[] = []

    const call = new GeminiLiveVoiceCall(
      {
        openMicrophone: async () => fakeVoiceStream(track),
        subscribe: async (onEvent) => {
          emitHostEvent = onEvent
          return {
            unsubscribe: () => {
              unsubscribed = true
            }
          }
        },
        sendAudio: async (pcm) => {
          sentAudio.push(pcm)
        },
        sendAudioStreamEnd: async () => {
          streamEndCount += 1
        },
        startCapture: async ({ onChunk }) => {
          emitCapturedChunk = onChunk
          return {
            stop: () => {
              captureStopped = true
            }
          }
        },
        createPlayer: (onPlayingChange) => {
          setPlaying = onPlayingChange
          return {
            enqueue: (pcm) => {
              playedChunks.push(pcm)
              onPlayingChange(true)
            },
            interrupt: () => {
              playerInterrupted += 1
              onPlayingChange(false)
            },
            stop: () => {
              playerStopped = true
            }
          }
        }
      },
      (state) => {
        states.push(`${state.phase}:${state.muted}:${state.speaking ?? 'none'}:${state.delegationStatus ?? 'idle'}`)
      }
    )

    await call.start()
    expect(call.current.phase).toBe('connecting')

    emitHostEvent?.({ type: 'ready', voice: 'Puck' })
    await Promise.resolve()
    await Promise.resolve()
    expect(call.current.phase).toBe('live')

    emitCapturedChunk?.('PCM_UP_1')
    expect(sentAudio).toEqual(['PCM_UP_1'])

    call.setMuted(true)
    expect(streamEndCount).toBe(1)
    emitCapturedChunk?.('PCM_MUTED')
    expect(sentAudio).toEqual(['PCM_UP_1'])

    emitHostEvent?.({ type: 'audio', pcmBase64: 'PCM_DOWN_1', sampleRate: 24000 })
    expect(playedChunks).toEqual(['PCM_DOWN_1'])
    expect(call.current.speaking).toBe('assistant')

    emitHostEvent?.({ type: 'interrupted' })
    expect(playerInterrupted).toBe(1)
    expect(call.current.speaking).toBeNull()

    emitHostEvent?.({ type: 'delegation', callId: 'd1', status: 'awaiting-approval' })
    expect(call.current.delegationStatus).toBe('awaiting-approval')

    call.stop()
    expect(captureStopped).toBe(true)
    expect(playerStopped).toBe(true)
    expect(track.stopped).toBe(true)
    expect(unsubscribed).toBe(true)
    expect(call.current.phase).toBe('ended')
    expect(setPlaying).not.toBeNull()
    expect(states.length).toBeGreaterThan(0)
  })

  it('surfaces api-key-missing cleanly when host refuses without a key', async () => {
    const track = new FakeVoiceTrack()
    let emitHostEvent: ((event: AgentSessionGeminiLiveEvent) => void) | null = null
    const call = new GeminiLiveVoiceCall(
      {
        openMicrophone: async () => fakeVoiceStream(track),
        subscribe: async (onEvent) => {
          emitHostEvent = onEvent
          return { unsubscribe: vi.fn() }
        },
        sendAudio: async () => {},
        sendAudioStreamEnd: async () => {}
      },
      () => {}
    )
    await call.start()
    emitHostEvent?.({ type: 'refused', reason: 'api-key-missing' })
    expect(call.current.phase).toBe('ended')
    expect(call.current.failure).toEqual({ kind: 'api-key-missing' })
    expect(track.stopped).toBe(true)
  })
})
