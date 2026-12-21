import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { SpeechModelState, VoiceSettings } from '../../../shared/speech/speech-types'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileSpeechCatalog } from './runtime-mobile-speech-catalog'

let modelStates: SpeechModelState[] = []
vi.mock('../../speech/speech-runtime-service', () => ({
  getSpeechModelManager: () => ({ getModelStates: async () => modelStates })
}))
vi.mock('../../speech/stt-worker-paths', () => ({ hasLocalSpeechRecognizer: () => true }))

async function recommendedIds(
  voice: Partial<VoiceSettings>,
  locale: string | undefined
): Promise<string[]> {
  const store = partialRuntimeStore({
    getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), speechGpu: 'off', ...voice } })
  })
  const setup = await new RuntimeMobileSpeechCatalog(() => store).list({ locale })
  return setup.models.filter((model) => model.recommended).map((model) => model.id)
}

const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const hostArch = Object.getOwnPropertyDescriptor(process, 'arch')

describe('RuntimeMobileSpeechCatalog recommended model', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', hostPlatform!)
    Object.defineProperty(process, 'arch', hostArch!)
  })

  it('follows the phone language unless the host sets a dictation language', async () => {
    expect(await recommendedIds({}, 'ko-KR')).toEqual(['sense-voice-zh-en-ja-ko-yue'])
    expect(await recommendedIds({ dictationLanguage: 'de' }, 'ko-KR')).toEqual([
      'parakeet-tdt-0.6b-v3-int8'
    ])
  })

  it('keeps the catalog default when it hears the language or the phone sends none', async () => {
    // Apple silicon with the GPU on, where a from-scratch pick would move English off the default.
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    Object.defineProperty(process, 'arch', { value: 'arm64' })
    expect(await recommendedIds({ speechGpu: 'auto' }, 'en-US')).toEqual([
      'parakeet-tdt-0.6b-v3-int8'
    ])
    expect(await recommendedIds({ speechGpu: 'auto' }, undefined)).toEqual([
      'parakeet-tdt-0.6b-v3-int8'
    ])
    expect(await recommendedIds({ speechGpu: 'auto' }, 'ko-KR')).toEqual(['whisper-large-v3-turbo'])
  })
})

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
