import { describe, expect, it, vi } from 'vitest'
import { createHostVoiceEngine } from './host-voice-engine'
import type { PageAudioPlayer } from './page-audio-player'
import type { ReadAloudClip } from '../../../../src/shared/speech/read-aloud/read-aloud-params'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (e: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const clip = (n: number): ReadAloudClip => ({
  mimeType: 'audio/mpeg',
  audioBase64: btoa(String(n))
})
const flush = () => new Promise<void>((r) => setTimeout(r, 0))

function fakePlayer() {
  const plays: { bytes: Uint8Array; done: Deferred<void> }[] = []
  const player = {
    unlock: vi.fn<() => void>(),
    play: vi.fn<PageAudioPlayer['play']>((bytes) => {
      const done = deferred<void>()
      plays.push({ bytes, done })
      return done.promise
    }),
    stop: vi.fn<() => void>(() => plays.forEach((p) => p.done.resolve()))
  } satisfies PageAudioPlayer
  return { player, plays }
}

function fakeSynthesis() {
  const calls: { text: string; reply: Deferred<ReadAloudClip> }[] = []
  const synthesize = vi.fn((text: string) => {
    const reply = deferred<ReadAloudClip>()
    calls.push({ text, reply })
    return reply.promise
  })
  return { synthesize, calls }
}

const decoded = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

function phoneVoice(available: boolean) {
  return {
    available,
    speak: vi.fn<(text: string) => Promise<void>>(() => Promise.resolve()),
    stop: vi.fn<() => void>()
  }
}
const noFallback = () => ({ fallback: phoneVoice(false), onHostVoiceLost: vi.fn<() => void>() })

describe('createHostVoiceEngine', () => {
  it('unlocks synchronously before the first await', () => {
    const { player } = fakePlayer()
    const { synthesize } = fakeSynthesis()
    void createHostVoiceEngine({ synthesize, player, ...noFallback() }).speak('One. Two.')
    expect(player.unlock).toHaveBeenCalledTimes(1)
  })

  it('plays segments in order and prefetches the next while one plays', async () => {
    const { player, plays } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const engine = createHostVoiceEngine({ synthesize, player, ...noFallback() })
    const long = 'x'.repeat(200)
    const spoken = engine.speak(`${long} one.\nSecond block.`)
    await flush()
    expect(calls.map((c) => c.text)).toEqual([`${long} one.`])
    calls[0].reply.resolve(clip(1))
    await flush()
    // Segment 2 is requested while segment 1 plays.
    expect(calls.map((c) => c.text)).toEqual([`${long} one.`, 'Second block.'])
    expect(plays).toHaveLength(1)
    expect(decoded(plays[0].bytes)).toBe('1')
    calls[1].reply.resolve(clip(2))
    await flush()
    expect(plays).toHaveLength(1)
    plays[0].done.resolve()
    await flush()
    expect(plays).toHaveLength(2)
    expect(decoded(plays[1].bytes)).toBe('2')
    plays[1].done.resolve()
    await spoken
  })

  it('a stopped turn never plays a clip that arrives late', async () => {
    const { player } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const engine = createHostVoiceEngine({ synthesize, player, ...noFallback() })
    const spoken = engine.speak('Hello there.')
    await flush()
    engine.stop()
    expect(player.stop).toHaveBeenCalledTimes(1)
    calls[0].reply.resolve(clip(1))
    await spoken
    expect(player.play).not.toHaveBeenCalled()
  })

  it('a new speak supersedes the previous turn', async () => {
    const { player, plays } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const engine = createHostVoiceEngine({ synthesize, player, ...noFallback() })
    const first = engine.speak('First reply.')
    await flush()
    const second = engine.speak('Second reply.')
    await flush()
    calls[0].reply.resolve(clip(1))
    calls[1].reply.resolve(clip(2))
    await first
    await flush()
    expect(plays.map((p) => decoded(p.bytes))).toEqual(['2'])
    plays[0].done.resolve()
    await second
  })

  it("reads the reply with the phone's voice when the host's first clip fails", async () => {
    const { player } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const fallback = phoneVoice(true)
    const phoneDone = deferred<void>()
    fallback.speak.mockReturnValue(phoneDone.promise)
    const engine = createHostVoiceEngine({ synthesize, player, fallback, onHostVoiceLost: vi.fn() })
    const spoken = engine.speak('Hello there.')
    await flush()
    calls[0].reply.reject(new Error('runtime_error: provider_error'))
    await flush()
    expect(fallback.speak).toHaveBeenCalledWith('Hello there.')
    engine.stop()
    expect(fallback.stop).toHaveBeenCalledTimes(1)
    phoneDone.resolve()
    await spoken
  })

  it.each([
    ['audio_decode_failed', 1],
    // A phone call took the audio: the phone's voice must not talk over it.
    ['audio_interrupted', 0]
  ])('first clip fails to play with %s: phone voice reads %i times', async (reason, reads) => {
    const { player, plays } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const fallback = phoneVoice(true)
    const engine = createHostVoiceEngine({ synthesize, player, fallback, onHostVoiceLost: vi.fn() })
    const spoken = engine.speak('Hello there.')
    calls[0].reply.resolve(clip(1))
    await flush()
    plays[0].done.reject(new Error(reason))
    await spoken
    expect(fallback.speak).toHaveBeenCalledTimes(reads)
  })

  it('a later clip that fails to play never starts the reply over', async () => {
    const { player, plays } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const fallback = phoneVoice(true)
    const engine = createHostVoiceEngine({ synthesize, player, fallback, onHostVoiceLost: vi.fn() })
    const spoken = engine.speak(`${'x'.repeat(200)} one.\nSecond block.`)
    calls[0].reply.resolve(clip(1))
    await flush()
    calls[1].reply.resolve(clip(2))
    plays[0].done.resolve()
    await flush()
    plays[1].done.reject(new Error('audio_decode_failed'))
    await spoken
    expect(fallback.speak).not.toHaveBeenCalled()
  })

  it('reports a host that no longer has a voice server, and only that', async () => {
    const { player } = fakePlayer()
    const { synthesize, calls } = fakeSynthesis()
    const onHostVoiceLost = vi.fn<() => void>()
    const engine = createHostVoiceEngine({
      synthesize,
      player,
      fallback: phoneVoice(false),
      onHostVoiceLost
    })
    const lost = engine.speak('One.')
    await flush()
    calls[0].reply.reject(new Error('invalid_argument: read_aloud_not_configured'))
    await lost
    expect(onHostVoiceLost).toHaveBeenCalledTimes(1)
    const down = engine.speak('Two.')
    await flush()
    calls[1].reply.reject(new Error('runtime_error: timeout'))
    await down
    expect(onHostVoiceLost).toHaveBeenCalledTimes(1)
  })
})
