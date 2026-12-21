import { describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { deleteLocalSpeechModel } from './speech-model-deletion'
import { chooseWhisperModelFile } from './whisper-model-file-choice'

function store(voice: Partial<VoiceSettings>) {
  const state = { voice: { ...getDefaultVoiceSettings(), ...voice } }
  return {
    state,
    getSettings: () => state,
    updateSettings: vi.fn((updates: { voice: VoiceSettings }) => {
      state.voice = updates.voice
    })
  }
}

describe('chooseWhisperModelFile', () => {
  it('saves and selects the file once the engine loaded it', async () => {
    const settings = store({ sttModel: 'sense-voice-zh-en-ja-ko-yue', dictationLanguage: 'ko' })
    const probeWhisperModelFile = vi.fn(async () => ({ languages: ['en', 'ko'] }))
    await expect(
      chooseWhisperModelFile(settings, { probeWhisperModelFile }, '/Models/ggml-turbo.bin')
    ).resolves.toEqual({ status: 'ok', path: '/Models/ggml-turbo.bin' })
    expect(probeWhisperModelFile).toHaveBeenCalledWith('/Models/ggml-turbo.bin')
    expect(settings.state.voice).toMatchObject({
      sttModel: 'whisper-file',
      whisperModelFile: '/Models/ggml-turbo.bin',
      whisperModelFileLanguages: ['en', 'ko'],
      dictationLanguage: 'ko'
    })
    expect(settings.updateSettings).toHaveBeenCalledWith(expect.anything(), {
      notifyListeners: true
    })
  })

  it('leaves the model in use and the earlier file alone when the new file fails', async () => {
    const settings = store({
      sttModel: 'whisper-file',
      whisperModelFile: '/Models/ggml-turbo.bin',
      dictationLanguage: 'ko'
    })
    const result = await chooseWhisperModelFile(
      settings,
      { probeWhisperModelFile: async () => ({ reason: 'not-whisper' }) },
      '/Models/ggml-silero-v6.2.0.bin'
    )
    expect(result).toEqual({ status: 'error', reason: 'not-whisper' })
    expect(settings.updateSettings).not.toHaveBeenCalled()
    expect(settings.state.voice.whisperModelFile).toBe('/Models/ggml-turbo.bin')
  })

  it('takes an English-only file with Korean set, leaving Korean to auto-detect', async () => {
    const settings = store({ sttModel: 'sense-voice-zh-en-ja-ko-yue', dictationLanguage: 'ko' })
    const result = await chooseWhisperModelFile(
      settings,
      { probeWhisperModelFile: async () => ({ languages: ['en'] }) },
      '/Models/ggml-small.en.bin'
    )
    expect(result).toEqual({ status: 'ok', path: '/Models/ggml-small.en.bin' })
    expect(settings.state.voice).toMatchObject({
      sttModel: 'whisper-file',
      whisperModelFileLanguages: ['en'],
      dictationLanguage: 'ko'
    })
  })

  it('keeps settings changed while the file was loading', async () => {
    const settings = store({ dictationLanguage: 'ko', removeFillerWords: false })
    await chooseWhisperModelFile(
      settings,
      {
        probeWhisperModelFile: async () => {
          settings.state.voice = { ...settings.state.voice, removeFillerWords: true }
          return { languages: ['en', 'ko'] }
        }
      },
      '/Models/ggml-turbo.bin'
    )
    expect(settings.state.voice.removeFillerWords).toBe(true)
  })

  it('keeps a model picked during the load selected and only saves the file', async () => {
    const settings = store({ sttModel: 'sense-voice-zh-en-ja-ko-yue', dictationLanguage: 'ko' })
    await chooseWhisperModelFile(
      settings,
      {
        probeWhisperModelFile: async () => {
          settings.state.voice = { ...settings.state.voice, sttModel: 'parakeet-tdt-0.6b-v3-int8' }
          return { languages: ['en', 'ko'] }
        }
      },
      '/Models/ggml-turbo.bin'
    )
    expect(settings.state.voice).toMatchObject({
      sttModel: 'parakeet-tdt-0.6b-v3-int8',
      whisperModelFile: '/Models/ggml-turbo.bin',
      whisperModelFileLanguages: ['en', 'ko']
    })
  })

  it('keeps a file forgotten while a later pick was loading forgotten', async () => {
    const settings = store({ sttModel: 'whisper-file', whisperModelFile: '/Models/ggml-turbo.bin' })
    let finishLoad: (result: { languages: string[] }) => void = () => {}
    const pick = chooseWhisperModelFile(
      settings,
      { probeWhisperModelFile: () => new Promise((resolve) => (finishLoad = resolve)) },
      '/Models/ggml-turbo.bin'
    )
    await deleteLocalSpeechModel({
      store: settings,
      modelManager: { deleteModel: vi.fn() },
      sttService: { prepareModelForDeletion: async () => {} },
      modelId: 'whisper-file'
    })
    finishLoad({ languages: ['en', 'ko'] })
    await expect(pick).resolves.toEqual({ status: 'canceled' })
    expect(settings.state.voice).toMatchObject({ sttModel: '' })
    expect(settings.state.voice.whisperModelFile).toBeUndefined()
  })
})
