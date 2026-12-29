import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type { SpeechModelManifest, VoiceSettings } from '#shared/speech/speech-types'
import { setUpDictation } from './first-run-setup'
import { voiceSpeechModelRows } from './voice-speech-model-rows'

vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, text: string) => text }))
vi.mock('sonner', () => ({ toast: { message: vi.fn(), error: vi.fn() } }))

const catalog: SpeechModelManifest[] = [
  {
    id: 'local-multilingual',
    label: 'Multilingual',
    type: 'whisper',
    provider: 'local',
    language: 'multilingual',
    languages: ['en', 'zh'],
    sampleRate: 16000,
    streaming: false,
    recommended: true
  }
]

function desktop(permission: () => Promise<string> = async () => 'granted') {
  const voice = getDefaultVoiceSettings()
  const downloads: string[] = []
  vi.stubGlobal('window', {
    api: {
      speech: {
        getCatalog: async ({ recommend }: { recommend: boolean }) => (recommend ? catalog : []),
        getModelStates: async () => [],
        downloadModel: async (id: string) => {
          downloads.push(id)
        }
      },
      developerPermissions: {
        request: async ({ id }: { id: string }) => ({
          status: id === 'microphone' ? await permission() : 'denied'
        })
      }
    }
  })
  const options = {
    readVoice: () => voice,
    updateVoiceSettings: (patch: Partial<VoiceSettings>) => {
      Object.assign(voice, patch)
    },
    refreshModelStates: () => {}
  }
  return { voice, downloads, options }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('enables the host recommendation from the Dictation switch', async () => {
  const { voice, downloads, options } = desktop()
  await setUpDictation({ ...options, catalog, modelStates: [] })
  expect(voice).toMatchObject({ sttModel: 'local-multilingual', enabled: true })
  expect(downloads).toEqual(['local-multilingual'])
})

it('selects the first explicit download even when another model is recommended', async () => {
  const { voice, downloads, options } = desktop(async () => 'unsupported')
  await setUpDictation({ ...options, catalog, modelStates: [], downloadId: 'local-small' })
  expect(voice).toMatchObject({ sttModel: 'local-small', enabled: true })
  expect(downloads).toEqual(['local-small'])
})

it('fetches the host choice for a feature tip without a mounted Settings pane', async () => {
  const { voice, downloads, options } = desktop()
  await setUpDictation(options)
  expect(voice).toMatchObject({ sttModel: 'local-multilingual', enabled: true })
  expect(downloads).toEqual(['local-multilingual'])
})

it('keeps a downloaded selection disabled when microphone access is denied', async () => {
  const { voice, downloads, options } = desktop(async () => 'denied')
  await setUpDictation({
    ...options,
    catalog,
    modelStates: [{ id: 'local-multilingual', status: 'ready' }]
  })
  expect(voice).toMatchObject({ sttModel: 'local-multilingual', enabled: false })
  expect(downloads).toEqual([])
})

it('preserves a different active model when downloading another', async () => {
  const { voice, downloads, options } = desktop()
  voice.sttModel = 'existing'
  await setUpDictation({ ...options, downloadId: 'local-small' })
  expect(voice).toMatchObject({ sttModel: 'existing', enabled: false })
  expect(downloads).toEqual(['local-small'])
})

it('does not overwrite a model chosen while the permission prompt is open', async () => {
  const { voice, options } = desktop(async () => {
    voice.sttModel = 'later-choice'
    return 'granted'
  })
  await setUpDictation(options)
  expect(voice).toMatchObject({ enabled: false, sttModel: 'later-choice' })
})

it('pins the recommended local model without reordering the other choices', () => {
  const models = ['first', 'second', 'suggested', 'last'].map((id) => ({
    ...catalog[0],
    id,
    recommended: id === 'suggested'
  }))
  const rows = voiceSpeechModelRows(models, [], 'local', 'en', '', 'suggested')
  expect(rows.map((row) => row.manifest.id)).toEqual(['suggested', 'first', 'second', 'last'])
})
