// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { isNativeChatWav } from '../../../../shared/native-chat/media/native-chat-audio'
import { createNativeAudioRecording } from './native-audio-recording'
import { changeNativeAudioTempo } from './native-audio-tempo'

function frame(level: number): Float32Array {
  return new Float32Array(1600).fill(level)
}

it('keeps normal pauses and both edges of a long pause in speech order', () => {
  const recording = createNativeAudioRecording()
  const speech = frame(0.12)
  const soft = frame(-0.006)
  const gap = Array.from({ length: 20 }, (_, index) => frame(index / 10000))
  const pause = gap.slice(0, 10)
  for (const chunk of [speech, ...pause, soft, ...gap, speech]) {
    recording.keep(chunk)
  }
  const expected = [speech, ...pause, soft, gap[0], gap[1], gap[18], gap[19], speech]
  const samples = recording.samples()
  expect(samples.length).toBe(17 * 1600)
  for (const [index, chunk] of expected.entries()) {
    expect(samples.subarray(index * 1600, (index + 1) * 1600)).toEqual(chunk)
  }
})

it('keeps a brief sound with 200 ms of surrounding silence in the WAV', async () => {
  const recording = createNativeAudioRecording(undefined, { nativeAudioSpeed: 1 })
  const quiet = Array<Float32Array>(30).fill(frame(0))
  const sound = frame(0)
  sound[800] = 0.125
  for (const chunk of [...quiet, sound, ...quiet]) {
    recording.keep(chunk)
  }
  const url = await recording.dataUrl(new AbortController().signal)
  expect(url).toMatch(/^data:audio\/wav;base64,/)
  const wav = Buffer.from(url!.split(',')[1], 'base64')
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
  expect(wav.readUInt32LE(24)).toBe(16000)
  expect(wav.length).toBe(44 + 8000 * 2)
  expect(wav.readInt16LE(44 + 4000 * 2)).toBe(4095)
})

it.each([true, false])(
  'omits a silent recording with trimming set to %s',
  async (trimNativeAudioSilence) => {
    const recording = createNativeAudioRecording(undefined, { trimNativeAudioSilence })
    recording.keep(frame(0))
    await expect(recording.dataUrl(new AbortController().signal)).resolves.toBeNull()
  }
)

it('keeps the stop tail inside the native chat WAV budget', async () => {
  let stops = 0
  const recording = createNativeAudioRecording(
    () => {
      stops += 1
    },
    { nativeAudioSpeed: 1, trimNativeAudioSilence: false }
  )
  const speech = frame(0.1)
  for (let index = 0; index < 800; index++) {
    recording.keep(speech)
  }
  expect(stops).toBe(1)
  const url = await recording.dataUrl(new AbortController().signal)
  expect(isNativeChatWav(url!)).toBe(true)
})

it('applies a saved 2x tempo independently of pause trimming', async () => {
  const recording = createNativeAudioRecording(undefined, {
    nativeAudioSpeed: 2,
    trimNativeAudioSilence: false
  })
  recording.keep(frame(0.2))
  for (let i = 0; i < 20; i++) {
    recording.keep(frame(0))
  }
  recording.keep(frame(-0.2))
  const url = await recording.dataUrl(new AbortController().signal)
  const wav = Buffer.from(url!.split(',')[1], 'base64')
  expect(wav.length).toBe(44 + 17600 * 2)
  expect(wav.readInt16LE(44)).toBe(6553)
  expect(wav.readInt16LE(44 + 8800 * 2)).toBe(0)
  expect(wav.readInt16LE(wav.length - 2)).toBe(-6553)
})

it.each([1, 1.5, 2, 2.5] as const)('preserves pitch, peaks and both ends at %sx', async (speed) => {
  const tone = Float32Array.from(
    { length: 24013 },
    (_, i) => 0.8 * Math.cos((2 * Math.PI * 173 * i) / 16000)
  )
  const output = await changeNativeAudioTempo(tone, speed, new AbortController().signal)
  expect(output.length).toBe(Math.round(tone.length / speed))
  expect(output.slice(0, 160)).toEqual(tone.slice(0, 160))
  expect(output.slice(-160)).toEqual(tone.slice(-160))
  let crossings = 0
  let peak = 0
  for (let i = 1; i < output.length; i++) {
    if (output[i - 1] < 0 && output[i] >= 0) {
      crossings++
    }
    peak = Math.max(peak, Math.abs(output[i]))
  }
  expect(peak).toBeLessThanOrEqual(Math.fround(0.8))
  expect(Math.abs((crossings * 16000) / output.length - 173)).toBeLessThan(3)
})

it('propagates cancellation during tempo processing', async () => {
  const controller = new AbortController()
  const audio = new Float32Array(1000000).fill(0.1)
  const result = changeNativeAudioTempo(audio, 2, controller.signal)
  controller.abort(new Error('capture canceled'))
  await expect(result).rejects.toThrow('capture canceled')
})
