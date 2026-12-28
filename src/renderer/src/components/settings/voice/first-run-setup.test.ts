import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../../../shared/orca-profiles/constants'
import { setUpVoice } from './first-run-setup'

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup(sttModel = '') {
  const voice = { ...getDefaultVoiceSettings(), enabled: false, sttModel }
  const permission = Promise.withResolvers<{ status: string }>()
  const downloading = new Set<string>()
  vi.stubGlobal('window', {
    api: {
      developerPermissions: { request: () => permission.promise },
      speech: {
        getCatalog: async () => [
          { id: 'whisper-tiny' },
          { id: 'qwen3-asr-0.6b', recommended: true }
        ],
        downloadModel: async (id: string) => downloading.add(id)
      }
    }
  })
  const run = (modelId?: string) =>
    setUpVoice({
      modelId,
      readVoice: () => ({ ...voice }),
      updateVoice: (updates) => {
        Object.assign(voice, updates)
      },
      refresh: () => {},
      markSeen: () => {}
    })
  return { voice, permission, downloading, run }
}

describe('first dictation setup', () => {
  it('uses the recommended model when enabling without a selection', async () => {
    const { voice, permission, downloading, run } = setup()
    const pending = run()
    permission.resolve({ status: 'granted' })
    await pending
    expect(voice).toMatchObject({ sttModel: 'qwen3-asr-0.6b', enabled: true })
    expect([...downloading]).toEqual(['qwen3-asr-0.6b'])
  })

  it('selects an explicit download on hosts without a permission prompt', async () => {
    const { voice, permission, downloading, run } = setup()
    permission.resolve({ status: 'unsupported' })
    await run('whisper-tiny')
    expect(voice).toMatchObject({ sttModel: 'whisper-tiny', enabled: true })
    expect([...downloading]).toEqual(['whisper-tiny'])
  })

  it('does not replace a saved model or restart its download', async () => {
    const { voice, permission, downloading, run } = setup('whisper-tiny')
    permission.resolve({ status: 'granted' })
    await run()
    expect(voice).toMatchObject({ sttModel: 'whisper-tiny', enabled: true })
    expect([...downloading]).toEqual([])
  })

  it('keeps a newer choice made while permission is pending', async () => {
    const { voice, permission, run } = setup()
    const pending = run()
    voice.sttModel = 'whisper-large-v3-turbo'
    permission.resolve({ status: 'granted' })
    await pending
    expect(voice).toMatchObject({ sttModel: 'whisper-large-v3-turbo', enabled: false })
  })

  it('leaves the microphone off if the prompt fails', async () => {
    const { voice, permission, run } = setup()
    permission.reject(new Error('permission unavailable'))
    await run('whisper-tiny')
    expect(voice).toMatchObject({ sttModel: 'whisper-tiny', enabled: false })
  })
})
