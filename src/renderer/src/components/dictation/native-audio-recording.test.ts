// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { isNativeChatWav } from '../../../../shared/native-chat/media/native-chat-audio'
import { createNativeAudioRecording } from './native-audio-recording'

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
  const recording = createNativeAudioRecording()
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

it('omits a silent recording', async () => {
  const recording = createNativeAudioRecording()
  recording.keep(frame(0))
  await expect(recording.dataUrl(new AbortController().signal)).resolves.toBeNull()
})

it('keeps the stop tail inside the native chat WAV budget', async () => {
  let stops = 0
  const recording = createNativeAudioRecording(() => {
    stops += 1
  })
  const speech = frame(0.1)
  for (let index = 0; index < 800; index++) {
    recording.keep(speech)
  }
  expect(stops).toBe(1)
  const url = await recording.dataUrl(new AbortController().signal)
  expect(isNativeChatWav(url!)).toBe(true)
})
