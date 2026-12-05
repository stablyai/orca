import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import type * as OpenAiTranscriptionClient from '../../speech/openai-transcription-client'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeMobileSpeechCatalog } from './runtime-mobile-speech-catalog'

vi.mock('../../speech/speech-runtime-service', () => ({
  getSpeechModelManager: () => ({ getModelStates: async () => [] })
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

describe('RuntimeMobileSpeechCatalog compatible provider', () => {
  it('saves the provider on the host and never hands the key back', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-compatible-speech-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.resetModules()
    vi.doMock('../../speech/openai-transcription-client', async (importOriginal) => ({
      ...(await importOriginal<typeof OpenAiTranscriptionClient>()),
      postOpenAiTranscription: async () => new Response('{}', { status: 400 })
    }))
    try {
      const { RuntimeMobileSpeechCatalog: Catalog } =
        await import('./runtime-mobile-speech-catalog')
      const catalog = new Catalog(() => null)
      const key = 'gsk_test_secret_value'
      const saved = await catalog.setCompatibleProvider({
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'whisper-large-v3-turbo',
        apiKey: key
      })
      expect(saved).toEqual({
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'whisper-large-v3-turbo',
        hasApiKey: true
      })
      expect(JSON.stringify(await catalog.compatibleProviderStatus())).not.toContain(key)
      // A blank key keeps the saved one while the endpoint is unchanged.
      expect(
        (
          await catalog.setCompatibleProvider({
            baseUrl: 'https://api.groq.com/openai/v1/',
            model: 'whisper-large-v3',
            apiKey: ''
          })
        )?.hasApiKey
      ).toBe(true)
      await catalog.clearCompatibleProvider()
      expect(await catalog.compatibleProviderStatus()).toBeNull()
    } finally {
      vi.doUnmock('../../speech/openai-transcription-client')
      vi.unstubAllEnvs()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
