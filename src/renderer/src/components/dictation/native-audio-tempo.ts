import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { DICTATION_SAMPLE_RATE } from '../../../../shared/rpc-contract/speech/speech-params'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import { adaptivePositions } from './native-audio-pace'

// WSOLA at 16 kHz: 20 ms windows with a 10 ms overlap and ±7.5 ms alignment search.
const HOP = DICTATION_SAMPLE_RATE / 100
const SEARCH = Math.round(HOP * 0.75)
const fade = Float32Array.from(
  { length: HOP },
  (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / (HOP - 1))
)

function align(input: Float32Array, reference: number, expected: number): number {
  let energy = 0
  for (let i = 0; i < HOP; i++) {
    energy += input[reference + i] ** 2
  }
  if (energy === 0) {
    return expected
  }

  const start = Math.max(reference, expected - SEARCH)
  const end = Math.min(input.length - 2 * HOP, expected + SEARCH)
  let best = expected
  let bestScore = -Infinity

  // Coarse search followed by sample-accurate refinement around the strongest match.
  function search(from: number, to: number, step: number): void {
    for (let offset = from; offset <= to; offset += step) {
      let correlation = 0
      let candidateEnergy = 0
      for (let i = 0; i < HOP; i++) {
        const sample = input[offset + i]
        correlation += sample * input[reference + i]
        candidateEnergy += sample * sample
      }
      const distance = (offset - expected) / SEARCH
      const score =
        correlation / Math.sqrt(energy * candidateEnergy + 1e-16) - 0.025 * distance ** 2
      if (score > bestScore) {
        bestScore = score
        best = offset
      }
    }
  }

  search(start, end, 4)
  search(Math.max(start, best - 3), Math.min(end, best + 3), 1)
  return best
}

export async function changeNativeAudioTempo(
  input: Float32Array,
  speed: NonNullable<VoiceSettings['nativeAudioSpeed']>,
  signal: AbortSignal,
  limit: VoiceSettings['nativeAudioMaxSpeed'] = 1.5,
  breaks: readonly number[] = []
): Promise<Float32Array> {
  throwIfSignalAborted(signal)
  if (speed === 1 || input.length < 3) {
    return input
  }

  let positions: number[] | undefined
  let length: number
  if (speed === 'auto') {
    // Preferences can also come from older or manually edited profiles.
    const maxSpeed = limit === 2 || limit === 2.5 ? limit : 1.5
    positions = adaptivePositions(input, maxSpeed, breaks)
    length = (positions.length - 1) * HOP
  } else {
    length = Math.max(2, Math.round(input.length / speed))
  }
  if (length >= input.length) {
    return input
  }
  const output = new Float32Array(length)
  const overlap = Math.min(HOP, Math.max(1, Math.floor(length / 3)))
  const last = Math.max(overlap, (Math.floor(length / HOP) - 2) * HOP)
  const tailStart = input.length - (length - last)
  output.set(input.subarray(0, overlap))
  let source = 0
  let deadline = performance.now() + 8
  for (let position = overlap; position <= last; position += HOP) {
    if (position % (256 * HOP) === 0 || performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      throwIfSignalAborted(signal)
      deadline = performance.now() + 8
    }
    // Anchor both ends and use absolute positions so alignment errors cannot accumulate.
    const reference = source + overlap
    const expected = positions
      ? Math.round((positions[position / HOP] * tailStart) / positions[last / HOP])
      : Math.round((position * tailStart) / last)
    source = position === last ? tailStart : align(input, reference, expected)
    for (let i = 0; i < overlap; i++) {
      const weight = overlap === HOP ? fade[i] : (i + 1) / overlap
      output[position + i] = input[reference + i] * (1 - weight) + input[source + i] * weight
    }
  }
  output.set(input.subarray(tailStart + overlap), last + overlap)
  return output
}
