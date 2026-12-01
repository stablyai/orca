import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WHISPER_MODEL_FILE_HEADER_BYTES } from '../../shared/speech/models/whisper-model-file'
import type { SttRecognizerModelInfo } from './stt-recognizer'
import type { SttWorkerProcess } from './stt-worker-process'
import { probeWhisperModelFile, whisperModelFileMismatch } from './whisper-model-file-probe'

function whisperFileBytes(): Uint8Array {
  const bytes = new Uint8Array(WHISPER_MODEL_FILE_HEADER_BYTES + 16)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x67676d6c, true)
  view.setInt32(4, 51866, true)
  view.setInt32(8, 1500, true)
  view.setInt32(40, 128, true)
  return bytes
}

/** A speech process that answers init the way the engine would. */
class FakeSpeechProcess extends EventEmitter implements SttWorkerProcess {
  readonly posted: unknown[] = []
  terminated = false

  constructor(private readonly reply: { model?: SttRecognizerModelInfo; error?: string }) {
    super()
  }

  postMessage(message: { type?: string }): void {
    this.posted.push(message)
    if (message.type === 'init') {
      const { model, error } = this.reply
      queueMicrotask(() =>
        this.emit('message', error ? { type: 'error', error } : { type: 'ready', model })
      )
    }
  }

  async terminate(): Promise<number> {
    this.terminated = true
    return 0
  }

  attachAudioPort(): boolean {
    return false
  }
}

const multilingual: SttRecognizerModelInfo = { arch: 'whisper', languages: ['en', 'ko', 'ja'] }

describe('probeWhisperModelFile', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'whisper-probe-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const probe = (path: string, worker: FakeSpeechProcess, language?: string) =>
    probeWhisperModelFile({
      spawnWorker: () => worker,
      speechModulesDir: '/speech',
      path,
      language
    })

  it('loads the file where it is and passes the dictation language to the engine', async () => {
    const path = join(dir, 'ggml-large-v3-turbo-q8_0.bin')
    writeFileSync(path, whisperFileBytes())
    const worker = new FakeSpeechProcess({ model: multilingual })
    await expect(probe(path, worker, 'ko')).resolves.toEqual({ languages: ['en', 'ko', 'ja'] })
    expect(worker.posted).toContainEqual(
      expect.objectContaining({
        type: 'init',
        modelDir: dir,
        files: ['ggml-large-v3-turbo-q8_0.bin'],
        language: 'ko'
      })
    )
    expect(worker.terminated).toBe(true)
  })

  it('rejects a missing or non-model file without starting the engine', async () => {
    const spawn = vi.fn()
    const args = { spawnWorker: spawn, speechModulesDir: '/speech', language: 'ko' }
    await expect(probeWhisperModelFile({ ...args, path: join(dir, 'gone.bin') })).resolves.toEqual({
      reason: 'unreadable'
    })
    const text = join(dir, 'notes.bin')
    writeFileSync(text, 'just some text, long enough to fill the whole header ...')
    await expect(probeWhisperModelFile({ ...args, path: text })).resolves.toEqual({
      reason: 'unreadable'
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports an engine load failure and stops the process', async () => {
    const path = join(dir, 'truncated.bin')
    writeFileSync(path, whisperFileBytes())
    const worker = new FakeSpeechProcess({ error: 'ModelLoadError: gguf load error (status 4)' })
    await expect(probe(path, worker, 'ko')).resolves.toEqual({
      reason: 'load-failed',
      error: 'ModelLoadError: gguf load error (status 4)'
    })
    expect(worker.terminated).toBe(true)
  })

  it('rejects a model that loads but does not hear the dictation language', async () => {
    const path = join(dir, 'ggml-small.en.bin')
    writeFileSync(path, whisperFileBytes())
    const worker = new FakeSpeechProcess({ model: { arch: 'whisper', languages: ['en'] } })
    await expect(probe(path, worker, 'ko')).resolves.toEqual({ reason: 'language', language: 'ko' })
  })
})

describe('whisperModelFileMismatch', () => {
  it('accepts a Whisper for the language, or for auto-detect', () => {
    expect(whisperModelFileMismatch(multilingual, 'ko')).toBeNull()
    expect(whisperModelFileMismatch({ arch: 'whisper', languages: ['en'] }, undefined)).toBeNull()
  })

  it('rejects other architectures and models that never said what they are', () => {
    expect(whisperModelFileMismatch({ arch: 'parakeet', languages: ['en'] }, 'en')).toEqual({
      reason: 'not-whisper'
    })
    expect(whisperModelFileMismatch(null, 'en')).toEqual({ reason: 'not-whisper' })
  })
})
