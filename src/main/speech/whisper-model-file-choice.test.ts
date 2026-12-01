import { describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../shared/speech/speech-types'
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
  it('saves and selects the file once the engine loaded it for the dictation language', async () => {
    const settings = store({ sttModel: 'sense-voice-zh-en-ja-ko-yue', dictationLanguage: 'ko' })
    const probeWhisperModelFile = vi.fn(async () => ({ languages: ['en', 'ko'] }))
    await expect(
      chooseWhisperModelFile(settings, { probeWhisperModelFile }, '/Models/ggml-turbo.bin')
    ).resolves.toEqual({ status: 'ok', path: '/Models/ggml-turbo.bin' })
    expect(probeWhisperModelFile).toHaveBeenCalledWith('/Models/ggml-turbo.bin', 'ko')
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
      { probeWhisperModelFile: async () => ({ reason: 'language', language: 'ko' }) },
      '/Models/ggml-small.en.bin'
    )
    expect(result).toEqual({ status: 'error', reason: 'language', language: 'ko' })
    expect(settings.updateSettings).not.toHaveBeenCalled()
    expect(settings.state.voice.whisperModelFile).toBe('/Models/ggml-turbo.bin')
  })

  it('asks for auto-detect when dictation is on auto', async () => {
    const settings = store({ dictationLanguage: 'auto' })
    const probeWhisperModelFile = vi.fn(async () => ({ languages: ['en'] }))
    await chooseWhisperModelFile(settings, { probeWhisperModelFile }, '/Models/ggml-turbo.bin')
    expect(probeWhisperModelFile).toHaveBeenCalledWith('/Models/ggml-turbo.bin', undefined)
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

  it('refuses the file when the dictation language changed during the load to one the file lacks', async () => {
    const settings = store({ sttModel: 'sense-voice-zh-en-ja-ko-yue', dictationLanguage: 'en' })
    const result = await chooseWhisperModelFile(
      settings,
      {
        probeWhisperModelFile: async () => {
          settings.state.voice = { ...settings.state.voice, dictationLanguage: 'ko' }
          return { languages: ['en'] }
        }
      },
      '/Models/ggml-small.en.bin'
    )
    expect(result).toEqual({ status: 'error', reason: 'language', language: 'ko' })
    expect(settings.updateSettings).not.toHaveBeenCalled()
    expect(settings.state.voice.sttModel).toBe('sense-voice-zh-en-ja-ko-yue')
  })
})
