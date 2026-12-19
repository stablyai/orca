import { afterEach, expect, it, vi } from 'vitest'
import { createMicrophoneFallbackNotice, watchMicrophoneTrack } from './microphone-recovery'

function microphone() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Recovery only observes events, readyState and stop.
  const track = Object.assign(new EventTarget(), {
    readyState: 'live',
    stop() {
      this.readyState = 'ended'
    }
  }) as MediaStreamTrack
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The watcher only reads these two track lists.
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track]
  } as MediaStream
  return { track, stream }
}

function capture(preferred: string | null = null) {
  vi.useFakeTimers()
  const devices = Object.assign(new EventTarget(), {
    getUserMedia: vi.fn<MediaDevices['getUserMedia']>()
  })
  vi.stubGlobal('navigator', { mediaDevices: devices })
  const { track } = microphone()
  const replacements: MediaStream[] = []
  const fallbacks: boolean[] = []
  const notices: number[] = []
  const report = createMicrophoneFallbackNotice(() => notices.push(replacements.length))
  let losses = 0
  const stop = watchMicrophoneTrack(
    track,
    preferred,
    (stream, fellBackToDefault) => {
      replacements.push(stream)
      fallbacks.push(fellBackToDefault)
      report(preferred, fellBackToDefault)
    },
    () => losses++
  )
  return { devices, track, replacements, fallbacks, notices, stop, losses: () => losses }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('recovers once per lost track and watches the replacement', async () => {
  const { devices, track, replacements, fallbacks, losses } = capture('headset')
  const first = microphone()
  const second = microphone()
  devices.getUserMedia.mockImplementation(async (constraints) => {
    const id = typeof constraints?.audio === 'object' && constraints.audio.deviceId
    if (!id || typeof id !== 'object' || !('exact' in id) || id.exact !== 'headset') {
      throw new Error('wrong device')
    }
    return replacements.length ? second.stream : first.stream
  })
  devices.dispatchEvent(new Event('devicechange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(replacements).toHaveLength(0)
  track.stop()
  track.dispatchEvent(new Event('ended'))
  devices.dispatchEvent(new Event('devicechange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(replacements).toEqual([first.stream])
  first.track.stop()
  devices.dispatchEvent(new Event('devicechange'))
  await vi.runAllTimersAsync()
  expect(replacements).toEqual([first.stream, second.stream])
  expect(fallbacks).toEqual([false, false])
  expect(losses()).toBe(0)
})

it('reports a default-input fallback and releases a late preferred stream', async () => {
  const { devices, track, replacements, fallbacks } = capture('headset')
  const preferred = Promise.withResolvers<MediaStream>()
  const late = microphone()
  const fallback = microphone()
  devices.getUserMedia.mockImplementation(async (constraints) =>
    typeof constraints?.audio === 'object' && constraints.audio.deviceId
      ? preferred.promise
      : fallback.stream
  )
  track.dispatchEvent(new Event('ended'))
  await vi.runAllTimersAsync()
  preferred.resolve(late.stream)
  await vi.advanceTimersByTimeAsync(0)
  expect(replacements).toEqual([fallback.stream])
  expect(fallbacks).toEqual([true])
  expect(late.track.readyState).toBe('ended')
})

it('warns again only after the preferred microphone has recovered', async () => {
  const { devices, track, notices } = capture('headset')
  const first = microphone()
  const continued = microphone()
  const recovered = microphone()
  const next = microphone()
  devices.getUserMedia
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(first.stream)
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(continued.stream)
    .mockResolvedValueOnce(recovered.stream)
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce(next.stream)

  for (const lost of [track, first.track, continued.track, recovered.track]) {
    lost.stop()
    lost.dispatchEvent(new Event('ended'))
    await vi.runAllTimersAsync()
  }
  expect(notices).toEqual([1, 4])
})

it('does not report a fallback when no microphone was chosen', async () => {
  const { devices, track, fallbacks } = capture()
  devices.getUserMedia.mockResolvedValue(microphone().stream)
  track.dispatchEvent(new Event('ended'))
  await vi.runAllTimersAsync()
  expect(fallbacks).toEqual([false])
})

it('reports loss once even when a retry stalls and later succeeds', async () => {
  const { devices, track, losses, replacements } = capture()
  const pending = Promise.withResolvers<MediaStream>()
  devices.getUserMedia.mockRejectedValueOnce(new Error('busy')).mockReturnValue(pending.promise)
  track.dispatchEvent(new Event('ended'))
  await vi.runAllTimersAsync()
  expect(losses()).toBe(1)
  const late = microphone()
  pending.resolve(late.stream)
  await vi.advanceTimersByTimeAsync(0)
  expect(late.track.readyState).toBe('ended')
  expect(replacements).toHaveLength(0)
})

it('discards pending audio after stop without reporting loss', async () => {
  const { devices, track, replacements, losses, stop } = capture()
  const late = microphone()
  devices.getUserMedia.mockResolvedValue(late.stream)
  track.dispatchEvent(new Event('ended'))
  stop()
  await vi.runAllTimersAsync()
  expect(late.track.readyState).toBe('ended')
  expect(replacements).toHaveLength(0)
  expect(losses()).toBe(0)
})
