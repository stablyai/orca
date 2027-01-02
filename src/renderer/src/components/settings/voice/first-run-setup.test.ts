import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import type {
  SpeechModelManifest,
  SpeechModelState,
  VoiceSettings
} from '#shared/speech/speech-types'
import {
  clearRemovedCloudModel,
  createSpeechCatalogLoader,
  keptOrSaved,
  nextCloudModel,
  setUpDictation,
  speechCatalogKey
} from './first-run-setup'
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
  const states: SpeechModelState[] = []
  const models = [...catalog]
  vi.stubGlobal('window', {
    api: {
      speech: {
        getCatalog: async () => models,
        getModelStates: async (request?: { setup: string }) =>
          states.map((state) =>
            request?.setup === state.id ? state : { ...state, restoring: undefined }
          ),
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
  return { voice, downloads, states, models, options }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('enables the host recommendation from the Dictation switch', async () => {
  const { voice, downloads, options } = desktop()
  await setUpDictation({ ...options, loadCatalog: createSpeechCatalogLoader() })
  expect(voice).toMatchObject({ sttModel: 'local-multilingual', enabled: true })
  expect(downloads).toEqual(['local-multilingual'])
})

it('selects the first explicit download even when another model is recommended', async () => {
  const { voice, downloads, options } = desktop(async () => 'unsupported')
  await setUpDictation({
    ...options,
    loadCatalog: createSpeechCatalogLoader(),
    downloadId: 'local-small'
  })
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
  const { voice, downloads, options, states } = desktop(async () => 'denied')
  states.push({ id: 'local-multilingual', status: 'ready' })
  await setUpDictation(options)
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

it('shares the pending pane recommendation with the switch', async () => {
  const { voice, downloads, options } = desktop()
  const pending = Promise.withResolvers<SpeechModelManifest[]>()
  const loadCatalog = createSpeechCatalogLoader()
  vi.spyOn(window.api.speech, 'getCatalog').mockReturnValueOnce(pending.promise)
  const mount = loadCatalog(speechCatalogKey(voice))
  const setup = setUpDictation({ ...options, loadCatalog })
  pending.resolve([{ ...catalog[0], id: 'pane-choice' }])
  await Promise.all([mount, setup])
  expect(voice).toMatchObject({ sttModel: 'pane-choice', enabled: true })
  expect(downloads).toEqual(['pane-choice'])
})

it('discards a pending German choice and waits for the Arabic catalog', async () => {
  const { voice, downloads, options } = desktop()
  const german = Promise.withResolvers<SpeechModelManifest[]>()
  const arabic = Promise.withResolvers<SpeechModelManifest[]>()
  vi.spyOn(window.api.speech, 'getCatalog')
    .mockReturnValueOnce(german.promise)
    .mockReturnValueOnce(arabic.promise)
  const loadCatalog = createSpeechCatalogLoader()
  voice.dictationLanguage = 'de'
  const stale = setUpDictation({ ...options, loadCatalog })
  voice.dictationLanguage = 'ar'
  const mount = loadCatalog(speechCatalogKey(voice))
  german.resolve([{ ...catalog[0], id: 'german' }])
  await stale
  expect(voice.sttModel).toBe('')
  expect(downloads).toEqual([])
  const setup = setUpDictation({ ...options, loadCatalog })
  arabic.resolve([{ ...catalog[0], id: 'arabic' }])
  await Promise.all([mount, setup])
  expect(voice).toMatchObject({ sttModel: 'arabic', enabled: true })
  expect(downloads).toEqual(['arabic'])
})

it('invalidates a resolved recommendation when GPU settings change', async () => {
  const { voice, downloads, options } = desktop()
  const loadCatalog = createSpeechCatalogLoader()
  voice.speechGpu = 'auto'
  vi.spyOn(window.api.speech, 'getCatalog').mockResolvedValueOnce([{ ...catalog[0], id: 'gpu' }])
  await loadCatalog(speechCatalogKey(voice))
  voice.speechGpu = 'off'
  await setUpDictation({ ...options, loadCatalog })
  expect(downloads).toEqual(['local-multilingual'])
})

it('leaves a cleared selection alone after permission is granted', async () => {
  const { voice, options } = desktop(async () => {
    voice.sttModel = ''
    return 'granted'
  })
  await setUpDictation(options)
  expect(voice).toMatchObject({ enabled: false, sttModel: '' })
})

it('ignores a pending recommendation when the pane unmounts', async () => {
  const { voice, downloads, options } = desktop()
  let mounted = true
  const setup = setUpDictation({ ...options, isMounted: () => mounted })
  mounted = false
  await setup
  expect(downloads).toEqual([])
  expect(voice).toMatchObject({ enabled: false, sttModel: '' })
})

it.each(['switch', 'tip'])(
  'restarts a missing local selection on explicit setup from the %s',
  async (source) => {
    const { voice, downloads, options, models, states } = desktop()
    models.push({ ...catalog[0], id: 'saved', recommended: false })
    voice.sttModel = 'saved'
    states.push({ id: 'saved', status: 'not-downloaded' })
    await setUpDictation({
      ...options,
      loadCatalog: source === 'switch' ? createSpeechCatalogLoader() : undefined
    })
    expect(voice).toMatchObject({ enabled: true, sttModel: 'saved' })
    expect(downloads).toEqual(['saved'])
  }
)

it.each(['ready', 'restoring', 'downloading', 'extracting', 'cloud'] as const)(
  'enables a saved model without starting another download for %s',
  async (status) => {
    const { voice, options, downloads, states, models } = desktop()
    voice.sttModel = 'saved'
    models.push({
      ...catalog[0],
      id: 'saved',
      recommended: false,
      provider: status === 'cloud' ? 'openai' : 'local'
    })
    states.push({
      id: 'saved',
      status: status === 'cloud' || status === 'restoring' ? 'not-downloaded' : status,
      restoring: status === 'restoring' ? true : undefined
    })
    await setUpDictation(options)
    expect(voice).toMatchObject({ enabled: true, sttModel: 'saved' })
    expect(downloads).toEqual([])
  }
)

it('does not enable after the language changes during the permission prompt', async () => {
  const { voice, options } = desktop(async () => {
    voice.dictationLanguage = 'ar'
    return 'granted'
  })
  voice.dictationLanguage = 'de'
  await setUpDictation(options)
  expect(voice).toMatchObject({ enabled: false, dictationLanguage: 'ar' })
})

it('replaces obsolete local files on explicit setup', async () => {
  const { voice, downloads, options, states } = desktop()
  voice.sttModel = 'local-multilingual'
  states.push({ id: voice.sttModel, status: 'error', needsUpdate: true })
  await setUpDictation(options)
  expect(downloads).toEqual(['local-multilingual'])
  expect(voice.enabled).toBe(true)
})

it('preserves an explicit selection while the model state is loading', async () => {
  const { voice, downloads, options } = desktop()
  vi.spyOn(window.api.speech, 'getModelStates').mockImplementationOnce(async () => {
    voice.sttModel = 'manual'
    return [{ id: 'local-multilingual', status: 'not-downloaded' }]
  })
  await setUpDictation(options)
  expect(voice).toMatchObject({ sttModel: 'manual', enabled: false })
  expect(downloads).toEqual([])
})

it('keeps a model chosen meanwhile when a cloud save or removal finishes', () => {
  const models: SpeechModelManifest[] = [
    ...catalog,
    { ...catalog[0], id: 'openai-gpt-transcribe', provider: 'openai', recommended: false },
    { ...catalog[0], id: 'openai-compatible', provider: 'openai-compatible', recommended: false }
  ]
  expect(nextCloudModel('local-multilingual', 'local-multilingual', 'openai-compatible')).toEqual({
    sttModel: 'openai-compatible'
  })
  expect(nextCloudModel('other-model', 'local-multilingual', 'openai-compatible')).toEqual({})
  expect(clearRemovedCloudModel('openai-compatible', models, 'openai-compatible')).toEqual({
    sttModel: ''
  })
  expect(clearRemovedCloudModel('local-multilingual', models, 'openai-compatible')).toEqual({})
  expect(clearRemovedCloudModel('openai-gpt-transcribe', models, 'openai')).toEqual({
    sttModel: ''
  })
  expect(clearRemovedCloudModel('local-multilingual', models, 'openai')).toEqual({})
})

it('keeps text typed in the provider dialog when the saved summary arrives late', () => {
  expect(keptOrSaved(null, undefined)).toBe('')
  expect(keptOrSaved(null, 'https://old.example/v1')).toBe('https://old.example/v1')
  expect(keptOrSaved('https://new.example/v1', 'https://old.example/v1')).toBe(
    'https://new.example/v1'
  )
  expect(keptOrSaved('', 'https://old.example/v1')).toBe('')
})
