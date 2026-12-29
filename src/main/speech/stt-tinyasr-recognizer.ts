import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { resampleToRate } from './stt-audio-resample'
import type { SttRecognizer, SttRecognizerInit, SttRecognizerPost } from './stt-recognizer'

const SAMPLE_RATE = 16_000
const ERROR_BYTES = 512
// Fewer live re-decodes, with the full beam kept for finished sentences: in the 2026-12 dev bench it used
// 39% of a slow laptop core instead of 55% and punctuated better.
const LOW_CPU = 1
const DEFAULT_BEAM = 0

/** The parts of tinyasr.h (API version 10) used here; pointers are offsets into `memory`, 0 is NULL. */
type TinyAsrExports = {
  memory: { buffer: ArrayBuffer }
  tinyasr_alloc(bytes: number): number
  tinyasr_dealloc(pointer: number, bytes: number): void
  tinyasr_clock(): number
  tinyasr_load(
    model: number,
    modelBytes: number,
    vad: number,
    vadBytes: number,
    error: number,
    errorBytes: number
  ): number
  tinyasr_session_new(
    models: number,
    language: number,
    clock: number,
    beam: number,
    lowCpu: number,
    error: number,
    errorBytes: number
  ): number
  tinyasr_session_set_context(
    session: number,
    title: number,
    description: number,
    caption: number,
    score: number
  ): void
  tinyasr_session_push(session: number, samples: number, count: number): number
  tinyasr_session_finish(session: number): number
  tinyasr_session_free(session: number): void
}

/** `join`: written without a space before it, as in Chinese. */
type TinyAsrWord = { text: string; join?: boolean }
type TinyAsrEvent =
  | { type: 'commit'; words: TinyAsrWord[] }
  | { type: 'partial'; open: TinyAsrWord[]; tail: TinyAsrWord[] }
  | { type: 'eou' }

type TinyAsrStream = { session: number; inputSamples: number }

function wordsText(words: readonly TinyAsrWord[]): string {
  return words.reduce((text, word) => text + (word.join || !text ? '' : ' ') + word.text, '')
}

/** tinyasr ends speech it takes for cut off with "...", which nobody dictated. */
function withoutCutOffMark(text: string): string {
  return text.replace(/\.{3}$/, '')
}

export async function createTinyAsrRecognizer(
  init: SttRecognizerInit,
  post: SttRecognizerPost
): Promise<SttRecognizer> {
  const read = (extension: string): Promise<Buffer> => {
    const name = init.files.find((file) => file.endsWith(extension))
    if (!name) {
      throw new Error(`No ${extension} file in: ${init.files.join(', ')}`)
    }
    return readFile(join(init.modelDir, name))
  }
  const unzip = promisify(gunzip)
  const [engine, model, vad] = await Promise.all([
    read('.wasm'),
    read('.tzf.gz').then((file) => unzip(file)),
    read('.onnx.gz').then((file) => unzip(file))
  ])
  const { instance } = await WebAssembly.instantiate(engine, {
    env: { now: () => performance.now() / 1000 }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog pins this file by hash, and its exports are tinyasr.h's.
  const tinyasr = instance.exports as unknown as TinyAsrExports

  // Views die when the memory grows, so each access takes a fresh one.
  const withBytes = <T>(bytes: Uint8Array, run: (pointer: number) => T): T => {
    const pointer = tinyasr.tinyasr_alloc(bytes.byteLength)
    new Uint8Array(tinyasr.memory.buffer, pointer, bytes.byteLength).set(bytes)
    try {
      return run(pointer)
    } finally {
      tinyasr.tinyasr_dealloc(pointer, bytes.byteLength)
    }
  }
  const withText = <T>(text: string, run: (pointer: number) => T): T =>
    withBytes(new TextEncoder().encode(`${text}\0`), run)
  const readText = (pointer: number): string => {
    const bytes = new Uint8Array(tinyasr.memory.buffer, pointer)
    return new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))
  }
  /** Runs a constructor that returns NULL and writes the reason on failure. */
  const create = (make: (error: number) => number): number =>
    withBytes(new Uint8Array(ERROR_BYTES), (error) => {
      const pointer = make(error)
      if (!pointer) {
        throw new Error(`TinyASR: ${readText(error)}`)
      }
      return pointer
    })

  const models = withBytes(model, (modelPointer) =>
    withBytes(vad, (vadPointer) =>
      create((error) =>
        tinyasr.tinyasr_load(
          modelPointer,
          model.byteLength,
          vadPointer,
          vad.byteLength,
          error,
          ERROR_BYTES
        )
      )
    )
  )
  const streams = new Map<string, TinyAsrStream>()

  const closeStream = (streamId: string): void => {
    const stream = streams.get(streamId)
    if (stream) {
      streams.delete(streamId)
      tinyasr.tinyasr_session_free(stream.session)
    }
  }

  const openStream = (streamId: string, vocabulary: readonly string[]): TinyAsrStream => {
    closeStream(streamId)
    const session = withText(init.language ?? '', (language) =>
      create((error) =>
        tinyasr.tinyasr_session_new(
          models,
          language,
          tinyasr.tinyasr_clock(),
          DEFAULT_BEAM,
          LOW_CPU,
          error,
          ERROR_BYTES
        )
      )
    )
    if (vocabulary.length > 0) {
      withText(vocabulary.join(', '), (title) =>
        tinyasr.tinyasr_session_set_context(session, title, 0, 0, 0)
      )
    }
    const stream = { session, inputSamples: 0 }
    streams.set(streamId, stream)
    return stream
  }

  const readEvents = (pointer: number): TinyAsrEvent[] => JSON.parse(readText(pointer))

  return {
    open: (streamId, vocabulary) => {
      openStream(streamId, vocabulary)
    },
    async feed(streamId, samples, sampleRate) {
      const stream = streams.get(streamId) ?? openStream(streamId, [])
      const audio = resampleToRate(samples, sampleRate || SAMPLE_RATE, SAMPLE_RATE)
      stream.inputSamples += samples.length
      const events = withBytes(
        new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength),
        (pointer) => readEvents(tinyasr.tinyasr_session_push(stream.session, pointer, audio.length))
      )
      let partial: string | undefined
      for (const event of events) {
        if (event.type === 'commit') {
          partial = undefined
          const text = wordsText(event.words)
          post({ type: 'chunk', streamId, text, samples: stream.inputSamples })
        } else if (event.type === 'partial') {
          partial = withoutCutOffMark(wordsText([...event.open, ...event.tail]))
        }
      }
      if (partial !== undefined) {
        post({ type: 'partial', streamId, text: partial })
      }
    },
    async finish(streamId) {
      const stream = streams.get(streamId)
      if (!stream) {
        return
      }
      try {
        const text = readEvents(tinyasr.tinyasr_session_finish(stream.session))
          .flatMap((event) => (event.type === 'commit' ? [wordsText(event.words)] : []))
          .join(' ')
        post({
          type: 'chunk',
          streamId,
          text: withoutCutOffMark(text),
          samples: stream.inputSamples
        })
      } finally {
        closeStream(streamId)
      }
    },
    discard: closeStream,
    // Decodes run on this thread, so none is running when a cancel arrives.
    cancel: () => undefined
  }
}
