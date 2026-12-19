import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { MAX_AUDIO_DATA_URL_BYTES } from '../../../../shared/native-chat/media/native-chat-audio'
import {
  DICTATION_SAMPLE_RATE,
  PCM_BYTES_PER_SAMPLE
} from '../../../../shared/rpc-contract/speech/speech-params'
import { measureDictationAudioChunk } from '../../../../shared/speech/dictation/dictation-audio-meter'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import { changeNativeAudioTempo } from './native-audio-tempo'
import { encodeMonoWav } from '../settings/voice/voice-microphone-test-wav'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'

// Worklet frames are 100 ms. Keep both edges of long pauses to protect soft consonants.
const PAUSE_FRAMES = 10
const EDGE_FRAMES = 2

const WAV_PREFIX = 'data:audio/wav;base64,'
const MAX_WAV_BYTES = Math.floor((MAX_AUDIO_DATA_URL_BYTES - WAV_PREFIX.length) / 4) * 3
const MAX_SAMPLES = Math.floor((MAX_WAV_BYTES - 44) / PCM_BYTES_PER_SAMPLE)
// Leave room for the stop tail and one partially filled worklet frame.
const STOP_AT_SAMPLES = MAX_SAMPLES - DICTATION_SAMPLE_RATE * 0.4

export function createNativeAudioRecording(
  onLimit?: () => void,
  {
    nativeAudioSpeed = 'auto',
    nativeAudioMaxSpeed,
    trimNativeAudioSilence = true
  }: Pick<VoiceSettings, 'nativeAudioSpeed' | 'nativeAudioMaxSpeed' | 'trimNativeAudioSilence'> = {}
) {
  const breaks: number[] = []
  const frames: Float32Array[] = []
  const quiet: Float32Array[] = []
  let longPause = false
  let committedSamples = 0
  let stopping = false
  let hasSound = false

  function keep(frame: Float32Array): void {
    const { rms, peak } = measureDictationAudioChunk(frame)
    const silent = rms < 0.004 && peak < 0.02
    if (trimNativeAudioSilence && silent) {
      quiet.push(frame)
      if (quiet.length > PAUSE_FRAMES) {
        longPause = true
      }
      if (longPause) {
        quiet.splice(EDGE_FRAMES, quiet.length - 2 * EDGE_FRAMES)
      }
      return
    }
    const pause = longPause && !frames.length ? quiet.slice(-EDGE_FRAMES) : quiet
    for (const [index, chunk] of pause.entries()) {
      if (committedSamples + chunk.length > STOP_AT_SAMPLES) {
        break
      }
      if (longPause && index === EDGE_FRAMES) {
        breaks.push(committedSamples)
      }
      frames.push(chunk)
      committedSamples += chunk.length
    }
    if (committedSamples + frame.length <= MAX_SAMPLES) {
      hasSound ||= !silent
      frames.push(frame)
      committedSamples += frame.length
    }
    quiet.length = 0
    longPause = false
    if (!stopping && committedSamples >= STOP_AT_SAMPLES) {
      stopping = true
      onLimit?.()
    }
  }

  function samples(): Float32Array {
    if (!hasSound) {
      return new Float32Array()
    }
    const tail = longPause ? quiet.slice(0, EDGE_FRAMES) : quiet
    const chunks = frames.slice()
    let length = committedSamples
    for (const chunk of tail) {
      if (length + chunk.length > MAX_SAMPLES) {
        break
      }
      chunks.push(chunk)
      length += chunk.length
    }
    const result = new Float32Array(length)
    let offset = 0
    for (const frame of chunks) {
      result.set(frame, offset)
      offset += frame.length
    }
    return result
  }

  async function dataUrl(signal: AbortSignal): Promise<string | null> {
    throwIfSignalAborted(signal)
    const audio = samples()
    if (!audio.length) {
      return null
    }
    const processed = await changeNativeAudioTempo(
      audio,
      nativeAudioSpeed,
      signal,
      nativeAudioMaxSpeed,
      breaks
    )
    throwIfSignalAborted(signal)
    const wav = encodeMonoWav(processed, DICTATION_SAMPLE_RATE)
    return `${WAV_PREFIX}${await blobToBase64(wav, signal)}`
  }

  return { keep, samples, dataUrl }
}
