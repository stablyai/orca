import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileSpeechCatalog } from './runtime-mobile-speech-catalog'

vi.mock('../../speech/speech-runtime-service', () => ({
  getSpeechModelManager: () => ({
    getModelStates: async () => [{ id: 'doubao-sauc-realtime', status: 'ready', progress: null }]
  })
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

  it('labels Doubao while keeping the provider value older mobile clients know', async () => {
    const store = partialRuntimeStore({ getSettings: () => ({ voice: getDefaultVoiceSettings() }) })
    const setup = await new RuntimeMobileSpeechCatalog(() => store).list()
    const doubao = setup.models.find((model) => model.id === 'doubao-sauc-realtime')
    const openAi = setup.models.find((model) => model.id === 'openai-gpt-transcribe')

    expect(doubao).toMatchObject({ provider: 'openai', cloudService: 'Doubao' })
    expect(openAi).toMatchObject({ provider: 'openai' })
    expect(openAi?.cloudService).toBeUndefined()
  })
})
