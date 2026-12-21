import { describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { deleteLocalSpeechModel } from './speech-model-deletion'

function deletion(voice: Partial<VoiceSettings>, modelId: string) {
  const state = { voice: { ...getDefaultVoiceSettings(), ...voice } }
  const store = {
    getSettings: () => state,
    updateSettings: vi.fn((updates: { voice: VoiceSettings }) => {
      state.voice = updates.voice
    })
  }
  const modelManager = { deleteModel: vi.fn(async () => {}) }
  const run = deleteLocalSpeechModel({
    store,
    modelManager,
    sttService: { prepareModelForDeletion: vi.fn(async () => {}) },
    modelId
  })
  return { state, store, modelManager, run }
}

describe('deleteLocalSpeechModel', () => {
  it('forgets the Whisper file and stops using it, never deleting the file itself', async () => {
    const { state, modelManager, run } = deletion(
      {
        sttModel: 'whisper-file',
        whisperModelFile: '/Models/ggml-turbo.bin',
        whisperModelFileLanguages: ['en', 'ko'],
        dictationLanguage: 'ko'
      },
      'whisper-file'
    )
    await run
    expect(modelManager.deleteModel).not.toHaveBeenCalled()
    expect(state.voice.sttModel).toBe('')
    expect(state.voice.whisperModelFile).toBeUndefined()
    expect(state.voice.whisperModelFileLanguages).toBeUndefined()
    expect(state.voice.dictationLanguage).toBe('ko')
  })

  it('forgets a Whisper file that is not in use without changing the model in use', async () => {
    const { state, run } = deletion(
      { sttModel: 'sense-voice-zh-en-ja-ko-yue', whisperModelFile: '/Models/ggml-turbo.bin' },
      'whisper-file'
    )
    await run
    expect(state.voice.sttModel).toBe('sense-voice-zh-en-ja-ko-yue')
    expect(state.voice.whisperModelFile).toBeUndefined()
  })

  it('keeps the Whisper file when another model is deleted', async () => {
    const { state, store, modelManager, run } = deletion(
      { sttModel: 'sense-voice-zh-en-ja-ko-yue', whisperModelFile: '/Models/ggml-turbo.bin' },
      'whisper-tiny'
    )
    await run
    expect(modelManager.deleteModel).toHaveBeenCalledWith('whisper-tiny')
    expect(store.updateSettings).not.toHaveBeenCalled()
    expect(state.voice.whisperModelFile).toBe('/Models/ggml-turbo.bin')
  })
})
