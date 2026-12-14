// 16 kHz PCM microphone capture (reusing dictation worklet) and 24 kHz interruptible PCM playback.

import captureWorkletUrl from '@/components/dictation/dictation-capture-worklet?worker&url'
import {
  DICTATION_CAPTURE_WORKLET_NAME,
  type DictationCaptureWorkletMessage,
  type DictationCaptureWorkletOptions
} from '@/components/dictation/dictation-capture-worklet-protocol'
import {
  GEMINI_LIVE_INPUT_SAMPLE_RATE,
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE
} from '../../../../../shared/agent-session/gemini-live-voice'

const CAPTURE_FRAME_SAMPLES = GEMINI_LIVE_INPUT_SAMPLE_RATE / 10
const CAPTURE_LEVEL_WINDOW_MS = 100

export function float32ToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    view.setInt16(i * 2, int16, true)
  }
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

export function pcm16Base64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64)
  const byteLength = binary.length - (binary.length % 2)
  const bytes = new Uint8Array(byteLength)
  for (let i = 0; i < byteLength; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const view = new DataView(bytes.buffer)
  const sampleCount = byteLength / 2
  const samples = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / 32768
  }
  return samples
}

export type GeminiLivePcmCaptureHandle = {
  stop: () => void
}

export async function startGeminiLivePcmCapture(input: {
  stream: MediaStream
  onChunk: (pcmBase64: string) => void
  onTrackEnded: () => void
}): Promise<GeminiLivePcmCaptureHandle> {
  const context = new AudioContext()
  const source = context.createMediaStreamSource(input.stream)
  let worklet: AudioWorkletNode | null = null
  let stopped = false

  const cleanupTracks = (): void => {
    for (const track of input.stream.getTracks()) {
      track.removeEventListener('ended', input.onTrackEnded)
      track.stop()
    }
  }

  for (const track of input.stream.getAudioTracks()) {
    track.addEventListener('ended', input.onTrackEnded)
  }

  try {
    await context.audioWorklet.addModule(captureWorkletUrl)
    if (stopped) {
      cleanupTracks()
      void context.close()
      return { stop: () => {} }
    }
    const processorOptions: DictationCaptureWorkletOptions = {
      outputSampleRate: GEMINI_LIVE_INPUT_SAMPLE_RATE,
      frameSamples: CAPTURE_FRAME_SAMPLES,
      levelWindowMs: CAPTURE_LEVEL_WINDOW_MS
    }
    worklet = new AudioWorkletNode(context, DICTATION_CAPTURE_WORKLET_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      processorOptions
    })
    worklet.port.onmessage = (event: MessageEvent<DictationCaptureWorkletMessage>) => {
      if (stopped || event.data?.type !== 'frame') {
        return
      }
      input.onChunk(float32ToPcm16Base64(event.data.samples))
    }
    source.connect(worklet)
    if (context.state === 'suspended') {
      await context.resume()
    }
  } catch (error) {
    stopped = true
    worklet?.disconnect()
    source.disconnect()
    cleanupTracks()
    void context.close()
    throw error
  }

  return {
    stop: () => {
      if (stopped) {
        return
      }
      stopped = true
      if (worklet) {
        worklet.port.onmessage = null
        worklet.disconnect()
        worklet = null
      }
      source.disconnect()
      cleanupTracks()
      if (context.state !== 'closed') {
        void context.close()
      }
    }
  }
}

export type GeminiLivePcmPlayerHandle = {
  enqueue: (pcmBase64: string) => void
  interrupt: () => void
  stop: () => void
}

export function createGeminiLivePcmPlayer(
  onPlayingChange: (playing: boolean) => void
): GeminiLivePcmPlayerHandle {
  let context: AudioContext | null = null
  let nextPlayTime = 0
  let stopped = false
  let playing = false
  const activeSources = new Set<AudioBufferSourceNode>()

  const setPlaying = (next: boolean): void => {
    if (playing !== next) {
      playing = next
      onPlayingChange(next)
    }
  }

  const ensureContext = (): AudioContext => {
    context ??= new AudioContext({ sampleRate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE })
    if (context.state === 'suspended') {
      void context.resume()
    }
    return context
  }

  const interrupt = (): void => {
    for (const node of activeSources) {
      node.onended = null
      try {
        node.stop()
      } catch {
        // Already ended source nodes may throw InvalidStateError on stop.
      }
      node.disconnect()
    }
    activeSources.clear()
    nextPlayTime = 0
    setPlaying(false)
  }

  return {
    enqueue: (pcmBase64: string) => {
      if (stopped) {
        return
      }
      const samples = pcm16Base64ToFloat32(pcmBase64)
      if (samples.length === 0) {
        return
      }
      const ctx = ensureContext()
      const buffer = ctx.createBuffer(1, samples.length, GEMINI_LIVE_OUTPUT_SAMPLE_RATE)
      buffer.copyToChannel(samples, 0)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      const startAt = Math.max(ctx.currentTime, nextPlayTime)
      nextPlayTime = startAt + buffer.duration
      activeSources.add(source)
      setPlaying(true)
      source.onended = () => {
        activeSources.delete(source)
        source.disconnect()
        if (activeSources.size === 0) {
          setPlaying(false)
        }
      }
      source.start(startAt)
    },
    interrupt,
    stop: () => {
      if (stopped) {
        return
      }
      stopped = true
      interrupt()
      const ctx = context
      context = null
      if (ctx && ctx.state !== 'closed') {
        void ctx.close()
      }
    }
  }
}
