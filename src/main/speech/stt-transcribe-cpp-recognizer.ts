import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as TranscribeCpp from 'transcribe-cpp'
import { appendDictationText } from '../../shared/speech/dictation/dictation-transcript-spacing'
import { resampleToRate } from './stt-audio-resample'
import { joinAudio, OFFLINE_DECODE_CHUNK_SECONDS } from './stt-offline-audio-chunker'
import { type LiveDecode, warmUpLiveDecode } from './stt-live-decode'
import { loadSileroVad } from './stt-vad-pause-segmenter'
import type { SttRecognizer, SttRecognizerInit, SttRecognizerPost } from './stt-recognizer'
import {
  COMMIT_AFTER_SECONDS,
  createStreamCoverage,
  dropStreamCoverage,
  LIVE_COMMIT_BY_SECONDS,
  notePhraseDecodeSpeed,
  performanceCoreThreads,
  SILENCE_COVERAGE_REPORT_SECONDS,
  type StreamCoverage
} from './stt-transcribe-cpp-stream'

export async function createTranscribeCppRecognizer(
  init: SttRecognizerInit,
  post: SttRecognizerPost
): Promise<SttRecognizer> {
  const entry = join(init.speechModulesDir, 'transcribe-cpp', 'dist', 'index.js')
  const transcribe: typeof TranscribeCpp = await import(pathToFileURL(entry).href)
  const gguf = init.files.find((file) => file.endsWith('.gguf'))
  if (!gguf) {
    throw new Error(`No .gguf model file in: ${init.files.join(', ')}`)
  }
  // Device setup (Metal shader library, Vulkan drivers) and reading the weights each report done,
  // so a cold disk or a busy machine isn't taken for a GPU that hung.
  await transcribe.initialize()
  post({ type: 'loading' })
  const model = await transcribe.TranscribeModel.load(join(init.modelDir, gguf))
  post({ type: 'loading' })
  // The child runs one call at a time, so every stream can share one session.
  const session = model.createSession({ nThreads: performanceCoreThreads() })
  const { languages } = model.capabilities
  // The setting is ISO-639-1; Nemotron names locales (ko-KR) and rejects the bare code.
  const language = init.language
    ? (languages.find((code) => code === init.language) ??
      languages.find((code) => code.startsWith(`${init.language}-`)))
    : undefined
  const baseOptions: TranscribeCpp.TranscribeOptions = {
    timestamps: 'none',
    ...(language ? { language } : {})
  }
  // A plain list as context, not the `vocabulary` option: in the 2026-11 dev bench that dropped
  // Whisper's sentence-final periods. Whisper keeps a long prompt's end, so the first terms go last.
  const streamOptions = (vocabulary: readonly string[]): TranscribeCpp.TranscribeOptions =>
    vocabulary.length > 0 && model.supports('context_prompt')
      ? { ...baseOptions, prompt: `${vocabulary.toReversed().join(', ')}.` }
      : baseOptions
  const modelRate = model.capabilities.nativeSampleRate || init.sampleRate
  const vadModel = await loadSileroVad(transcribe, init.vadModelPath, modelRate)
  const streams = new Map<string, StreamCoverage>()
  const controllers = new Map<string, AbortController>()

  const openStream = (streamId: string, vocabulary: readonly string[]): StreamCoverage => {
    // A dictation that starts beside a live one is pause-cut, so the two don't take the model from each other per feed.
    const live =
      model.capabilities.supportsStreaming &&
      ![...streams].some(([id, other]) => id !== streamId && other.live)
    // A VAD stream is per-dictation state, so each dictation gets its own session.
    const vad = vadModel?.createVadSession({ nThreads: 1 }) ?? null
    const stream = createStreamCoverage({
      session,
      options: streamOptions(vocabulary),
      modelRate,
      live,
      vad,
      vadFrameSamples: vadModel?.vadInfo.frameSamples
    })
    const replaced = streams.get(streamId)
    if (replaced) {
      controllers.get(streamId)?.abort()
      dropStreamCoverage(replaced)
    }
    canceled.delete(streamId)
    controllers.set(streamId, new AbortController())
    streams.set(streamId, stream)
    return stream
  }

  const transcribeChunk = async (
    chunk: Float32Array,
    options: TranscribeCpp.TranscribeOptions,
    signal?: AbortSignal
  ): Promise<string> => {
    if (signal?.aborted) {
      return ''
    }
    // transcribe-cpp lets one native stream hold the model at a time.
    const holder = [...streams].find(([, other]) => other.live?.holdsModel)
    if (holder) {
      await endLive(...holder)
    }
    try {
      return (await session.run(chunk, signal ? { ...options, signal } : options)).text
    } catch (error) {
      if (error instanceof transcribe.Aborted || signal?.aborted) {
        return ''
      }
      // Repetition loops (Whisper on noise) and length caps are about this audio, not the GPU; keep what decoded.
      if (error instanceof transcribe.OutputTruncated) {
        return error.partialResult?.text ?? ''
      }
      throw error
    }
  }

  // Stream position (model-rate samples) the segmenter has handed on, less chunks still waiting to be decoded.
  const position = (stream: StreamCoverage, undecoded: number) =>
    stream.resampledSamples - stream.segmenter.heldSamples - undecoded

  // `covered`: stream position (model-rate samples) the posted text accounts for. Reported in input-rate samples
  // so the host can trim the audio it keeps for a CPU replay.
  const report = (
    streamId: string,
    stream: StreamCoverage,
    text: string,
    covered: number,
    speech = false
  ) => {
    stream.reportedSamples = covered
    const samples = Math.round((covered * stream.inputSamples) / stream.resampledSamples)
    post({ type: 'chunk', streamId, text, samples, ...(speech ? { speech: true } : {}) })
  }

  // Canceled streams, until their queued discard runs; also covers a finish that already closed its stream.
  const canceled = new Set<string>()
  const spanLimit = OFFLINE_DECODE_CHUNK_SECONDS * modelRate

  // The span's phrases decode again together, so a pause mid-sentence doesn't capitalize the words after it.
  const commit = async (streamId: string, stream: StreamCoverage, undecoded: number) => {
    const { audio, texts, speech } = stream.span
    if (audio.length === 0 || canceled.has(streamId)) {
      return
    }
    stream.span = { audio: [], samples: 0, texts: [], speech: false }
    // Mid-batch, silence dropped before the batch's later phrases is not this span's: end at its last phrase.
    const last = audio.at(-1)
    const end = undecoded > 0 && last ? stream.segmenter.phraseEnd?.(last) : undefined
    const signal = controllers.get(streamId)?.signal
    const text =
      audio.length === 1 && texts.length === 1
        ? texts[0]
        : (await transcribeChunk(joinAudio(audio), stream.options, signal)).trim()
    if (!canceled.has(streamId)) {
      report(streamId, stream, text, end ?? position(stream, undecoded), speech)
    }
  }

  /** `live`: decode each phrase as it ends for live text; at stop only the commit decodes. */
  const decode = async (
    streamId: string,
    stream: StreamCoverage,
    chunks: Float32Array[],
    live: boolean
  ) => {
    if (canceled.has(streamId)) {
      return
    }
    let undecoded = chunks.reduce((total, chunk) => total + chunk.length, 0)
    const signal = controllers.get(streamId)?.signal
    for (const chunk of chunks) {
      if (canceled.has(streamId)) {
        return
      }
      if (stream.span.samples + chunk.length > spanLimit) {
        await commit(streamId, stream, undecoded)
        if (canceled.has(streamId)) {
          return
        }
      }
      undecoded -= chunk.length
      stream.span.audio.push(chunk)
      stream.span.samples += chunk.length
      stream.span.speech ||= stream.segmenter.isSpeech?.(chunk) === true
      if (!live) {
        continue
      }
      const startedAt = performance.now()
      const text = (await transcribeChunk(chunk, stream.options, signal)).trim()
      if (canceled.has(streamId)) {
        return
      }
      const decodeMs = performance.now() - startedAt
      stream.span.texts.push(text)
      post({ type: 'partial', streamId, text: stream.span.texts.reduce(appendDictationText, '') })
      const reached = position(stream, undecoded)
      if (stream.vad) {
        notePhraseDecodeSpeed(
          stream,
          decodeMs,
          ((reached - stream.decodedSamples) / modelRate) * 1000
        )
      }
      stream.decodedSamples = reached
    }
    if (stream.resampledSamples - stream.reportedSamples >= COMMIT_AFTER_SECONDS * modelRate) {
      await commit(streamId, stream, 0)
      if (canceled.has(streamId)) {
        return
      }
    }
    const dropped = position(stream, 0) - stream.reportedSamples
    if (stream.span.samples === 0 && dropped >= SILENCE_COVERAGE_REPORT_SECONDS * modelRate) {
      report(streamId, stream, '', position(stream, 0))
    }
  }

  // Only pause-cut streams report it: without the detector, nothing tells speech from silence.
  const notePendingSpeech = (streamId: string, stream: StreamCoverage, pending: boolean) => {
    if (stream.vad && stream.speechPending !== pending) {
      stream.speechPending = pending
      post({ type: 'speech-pending', streamId, pending })
    }
  }

  const feedLive = async (
    streamId: string,
    stream: StreamCoverage,
    live: LiveDecode,
    samples: Float32Array
  ) => {
    if (canceled.has(streamId)) {
      return
    }
    const update = await live.feed(samples, stream.resampledSamples)
    if (canceled.has(streamId)) {
      return
    }
    if (update?.type === 'partial') {
      post({ type: 'partial', streamId, text: update.text })
    } else if (update) {
      const silence =
        update.covered - stream.reportedSamples >= SILENCE_COVERAGE_REPORT_SECONDS * modelRate
      if (update.text || silence) {
        report(streamId, stream, update.text, update.covered)
      }
    }
    const held = (stream.resampledSamples - stream.reportedSamples) / modelRate
    if (held >= LIVE_COMMIT_BY_SECONDS || (held >= COMMIT_AFTER_SECONDS && live.atPause)) {
      await endLive(streamId, stream)
    }
  }

  // At stop, or when another dictation needs the model.
  const endLive = async (streamId: string, stream: StreamCoverage) => {
    const text = await stream.live?.end(!canceled.has(streamId))
    if (text != null && !canceled.has(streamId)) {
      report(streamId, stream, text, stream.resampledSamples)
    }
  }

  const closeStream = (streamId: string): StreamCoverage | undefined => {
    const stream = streams.get(streamId)
    streams.delete(streamId)
    return stream
  }

  // The first decode compiles GPU pipelines (seconds on Metal); pay it while loading, not on the first stop.
  await (model.capabilities.supportsStreaming
    ? warmUpLiveDecode(session, baseOptions, modelRate)
    : transcribeChunk(new Float32Array(Math.round(modelRate / 2)), baseOptions))

  return {
    open: (streamId, vocabulary) => {
      openStream(streamId, vocabulary)
    },
    async feed(streamId, samples, sampleRate) {
      const stream = streams.get(streamId) ?? openStream(streamId, [])
      // The binding borrows PCM until the run settles; copy only when resampleToRate returned the caller's view.
      const raw = resampleToRate(samples, sampleRate || modelRate, modelRate)
      const resampled = raw === samples ? new Float32Array(raw) : raw
      stream.inputSamples += samples.length
      stream.resampledSamples += resampled.length
      if (stream.live) {
        await feedLive(streamId, stream, stream.live, resampled)
        return
      }
      const phrases = await stream.segmenter.push(resampled, controllers.get(streamId)?.signal)
      if (canceled.has(streamId)) {
        return
      }
      // A cut phrase stays pending until its text is posted.
      notePendingSpeech(streamId, stream, phrases.length > 0 || !!stream.segmenter.phraseOpen)
      // Only beside a live dictation, whose native stream each decode ends, so this one decodes only to commit.
      const phraseText = !model.capabilities.supportsStreaming
      await decode(streamId, stream, phrases, phraseText)
      if (canceled.has(streamId)) {
        return
      }
      const textless = !phraseText && stream.span.samples > 0
      notePendingSpeech(streamId, stream, !!stream.segmenter.phraseOpen || textless)
    },
    async finish(streamId) {
      const stream = closeStream(streamId)
      if (!stream) {
        return
      }
      try {
        if (stream.live) {
          await endLive(streamId, stream)
          return
        }
        const flushed = await stream.segmenter.flush()
        if (canceled.has(streamId)) {
          return
        }
        await decode(streamId, stream, flushed, false)
        await commit(streamId, stream, 0)
        if (!canceled.has(streamId)) {
          notePendingSpeech(streamId, stream, false)
        }
      } finally {
        controllers.delete(streamId)
        dropStreamCoverage(stream)
      }
    },
    discard(streamId) {
      controllers.get(streamId)?.abort()
      controllers.delete(streamId)
      canceled.delete(streamId)
      const stream = closeStream(streamId)
      if (stream) {
        dropStreamCoverage(stream)
      }
    },
    cancel(streamId) {
      canceled.add(streamId)
      controllers.get(streamId)?.abort()
    }
  }
}
