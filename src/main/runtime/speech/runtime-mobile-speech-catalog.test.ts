import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { SpeechModelState, VoiceSettings } from '../../../shared/speech/speech-types'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileSpeechCatalog } from './runtime-mobile-speech-catalog'

let modelStates: SpeechModelState[] = []
vi.mock('../../speech/speech-runtime-service', () => ({
  getSpeechModelManager: () => ({ getModelStates: async () => modelStates }),
  getSpeechSttService: () => ({ hasSpeechGpu: async () => false })
}))
vi.mock('../../speech/stt-worker-paths', () => ({
  hasLocalSpeechRecognizer: () => true,
  getSpeechEngineModulesDir: () => '/speech-engine'
}))

describe('RuntimeMobileSpeechCatalog Whisper file', () => {
  const catalog = (): RuntimeMobileSpeechCatalog => {
    const store = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), speechGpu: 'off' } })
    })
    return new RuntimeMobileSpeechCatalog(() => store)
  }
  afterEach(() => {
    modelStates = []
  })

  it('lists the file model only once desktop Settings has a file it loaded', async () => {
    const ids = async (): Promise<string[]> =>
      (await catalog().list()).models.map((model) => model.id)
    expect(await ids()).not.toContain('whisper-file')
    modelStates = [{ id: 'whisper-file', status: 'error', error: 'whisper_model_file_missing' }]
    expect(await ids()).not.toContain('whisper-file')
    modelStates = [{ id: 'whisper-file', status: 'ready' }]
    expect(await ids()).toContain('whisper-file')
  })

  it('refuses to download it, since there is nothing to fetch', async () => {
    await expect(catalog().download('whisper-file')).rejects.toThrow('voice_model_not_downloadable')
  })

  it('keeps the earlier model when the phone picks a file that is gone', async () => {
    let voice: VoiceSettings = {
      ...getDefaultVoiceSettings(),
      speechGpu: 'off',
      sttModel: 'parakeet-tdt-0.6b-v3-int8'
    }
    const updateSettings = vi.fn((updates: { voice?: VoiceSettings }) => {
      voice = updates.voice ?? voice
    })
    const store = partialRuntimeStore({ getSettings: () => ({ voice }), updateSettings })
    const configure = (): ReturnType<RuntimeMobileSpeechCatalog['configure']> =>
      new RuntimeMobileSpeechCatalog(() => store).configure({ modelId: 'whisper-file' })
    modelStates = [{ id: 'whisper-file', status: 'error', error: 'whisper_model_file_missing' }]
    await expect(configure()).rejects.toThrow('voice_model_not_ready:file-missing')
    modelStates = []
    await expect(configure()).rejects.toThrow('voice_model_not_ready:file-missing')
    expect(updateSettings).not.toHaveBeenCalled()
    expect(voice.sttModel).toBe('parakeet-tdt-0.6b-v3-int8')
    modelStates = [{ id: 'whisper-file', status: 'ready' }]
    expect((await configure()).selectedModelId).toBe('whisper-file')
  })
})
