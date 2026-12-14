import type { MobileSpeechSetup } from '../dictation/mobile-dictation-setup'
import type { DictationTerm } from '../../../src/shared/speech/dictation/dictation-dictionary'

export interface VoiceSettingsOperations {
  load(): Promise<MobileSpeechSetup>
  configure(params: {
    enabled?: boolean
    modelId?: string
    dictationMode?: 'toggle' | 'hold'
    dictationHoldToRecord?: boolean
    dictationTerms?: DictationTerm[]
  }): Promise<MobileSpeechSetup>
  download(modelId: string): Promise<void>
  delete(modelId: string): Promise<MobileSpeechSetup>
}
