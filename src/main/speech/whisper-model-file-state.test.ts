import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getCatalogModel } from './model-catalog'
import { ModelManager } from './model-manager'
import type { OpenSpeechDownloadRequest } from './speech-model-download-response'
import { startSttDictation } from './stt-session-start'
import {
  createSttSessionState,
  localSttRecognizerConfig,
  sameSttRecognizerConfig
} from './stt-session-state'

describe("the 'whisper-file' model", () => {
  let dir: string
  let file: string | undefined
  let models: ModelManager
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'whisper-file-state-'))
    file = undefined
    const noDownloads: OpenSpeechDownloadRequest = () => {
      throw new Error('no downloads in this test')
    }
    models = new ModelManager(join(dir, 'speech-models'), noDownloads)
    models.whisperModelFile = () => file
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is ready while the chosen file is there, and says so when it moved', async () => {
    expect(await models.getModelState('whisper-file')).toEqual({
      id: 'whisper-file',
      status: 'not-downloaded'
    })
    file = join(dir, 'ggml-large-v3-turbo-q8_0.bin')
    writeFileSync(file, 'weights')
    expect(await models.getModelState('whisper-file')).toEqual({
      id: 'whisper-file',
      status: 'ready'
    })
    rmSync(file)
    expect(await models.getModelState('whisper-file')).toEqual({
      id: 'whisper-file',
      status: 'error',
      error: 'whisper_model_file_missing'
    })
  })

  it('refuses to dictate from a file that moved, with the code phones treat as setup', async () => {
    file = join(dir, 'ggml-large-v3-turbo-q8_0.bin')
    const state = createSttSessionState(models, () => {
      throw new Error('no speech process for a missing file')
    })
    await expect(
      startSttDictation(state, 'whisper-file', () => {}, [], 'desktop', 'ko')
    ).rejects.toThrow('voice_model_not_ready:file-missing')
    expect(state.sessions.size).toBe(0)
  })

  it('reloads the recognizer when another file is chosen, with the dictation language', () => {
    const manifest = getCatalogModel('whisper-file')!
    file = '/Models/ggml-large-v3-turbo-q8_0.bin'
    const turbo = localSttRecognizerConfig({ modelManager: models }, manifest, 'ko')
    expect(turbo).toEqual({ modelId: 'whisper-file', language: 'ko', modelFile: file })
    file = '/Models/ggml-large-v3-q4_0.bin'
    const large = localSttRecognizerConfig({ modelManager: models }, manifest, 'ko')
    expect(sameSttRecognizerConfig(turbo!, large!)).toBe(false)
    expect(sameSttRecognizerConfig(large!, { ...large! })).toBe(true)
  })

  it('leaves a language the chosen file lacks to auto-detect, as for other models', () => {
    const manifest = getCatalogModel('whisper-file')!
    file = '/Models/ggml-small.en.bin'
    models.whisperModelFileLanguages = () => ['en']
    expect(localSttRecognizerConfig({ modelManager: models }, manifest, 'ko')).toEqual({
      modelId: 'whisper-file',
      language: undefined,
      modelFile: file
    })
    expect(localSttRecognizerConfig({ modelManager: models }, manifest, 'en')?.language).toBe('en')
  })

  it('leaves downloaded models on their own folder', () => {
    file = '/Models/ggml-large-v3-turbo-q8_0.bin'
    const manifest = getCatalogModel('whisper-large-v3-turbo')!
    expect(localSttRecognizerConfig({ modelManager: models }, manifest, 'ko')).toEqual({
      modelId: 'whisper-large-v3-turbo',
      language: 'ko'
    })
    expect(
      localSttRecognizerConfig(
        { modelManager: models },
        getCatalogModel('openai-gpt-transcribe')!,
        'ko'
      )
    ).toBeNull()
  })
})
