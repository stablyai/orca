import { getDefaultVoiceSettings } from '../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../shared/speech/speech-types'
import { WHISPER_FILE_MODEL_ID } from '../../shared/speech/models/whisper-model-file'
import { getCatalogModel, isLocalSpeechModel } from './model-catalog'
import type { ModelManager } from './model-manager'
import type { SttService } from './stt-service'
import { revokePendingWhisperModelFileChoices } from './whisper-model-file-choice'

export type SpeechModelDeletionErrorCode =
  | 'voice_model_unknown'
  | 'voice_model_not_deletable'
  | 'voice_model_in_use'

export class SpeechModelDeletionError extends Error {
  constructor(readonly code: SpeechModelDeletionErrorCode) {
    super(code)
    this.name = 'SpeechModelDeletionError'
  }
}

type SpeechModelDeletionStore = {
  getSettings: () => {
    voice?: VoiceSettings
  }
  updateSettings: (
    updates: {
      voice: VoiceSettings
    },
    options?: { notifyListeners?: boolean; originWebContentsId?: number }
  ) => unknown
}

type DeleteLocalSpeechModelArgs = {
  store: SpeechModelDeletionStore
  modelManager: Pick<ModelManager, 'deleteModel'>
  sttService: Pick<SttService, 'prepareModelForDeletion'>
  modelId: string
}

export function getSpeechModelDeletionErrorCode(
  error: unknown
): SpeechModelDeletionErrorCode | null {
  if (error instanceof SpeechModelDeletionError) {
    return error.code
  }
  if (error instanceof Error && error.message === 'voice_model_in_use') {
    return 'voice_model_in_use'
  }
  return null
}

export async function deleteLocalSpeechModel({
  store,
  modelManager,
  sttService,
  modelId
}: DeleteLocalSpeechModelArgs): Promise<void> {
  const manifest = getCatalogModel(modelId)
  if (!manifest) {
    throw new SpeechModelDeletionError('voice_model_unknown')
  }
  if (!isLocalSpeechModel(manifest)) {
    throw new SpeechModelDeletionError('voice_model_not_deletable')
  }

  await sttService.prepareModelForDeletion(modelId)
  // The user's own Whisper file is never Orca's to delete; forgetting it is a settings change.
  if (modelId !== WHISPER_FILE_MODEL_ID) {
    await modelManager.deleteModel(modelId)
  } else {
    revokePendingWhisperModelFileChoices()
  }

  const currentVoice = store.getSettings().voice ?? getDefaultVoiceSettings()
  // Deleting the file model forgets the file; the file itself stays where the user keeps it.
  const forgetsFile = modelId === WHISPER_FILE_MODEL_ID && currentVoice.whisperModelFile
  if (currentVoice.sttModel === modelId || forgetsFile) {
    store.updateSettings(
      {
        voice: {
          ...currentVoice,
          ...(currentVoice.sttModel === modelId ? { sttModel: '' } : {}),
          ...(forgetsFile
            ? { whisperModelFile: undefined, whisperModelFileLanguages: undefined }
            : {})
        }
      },
      { notifyListeners: true }
    )
  }
}
