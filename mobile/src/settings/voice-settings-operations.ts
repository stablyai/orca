import type { DictationConfigChange, MobileSpeechSetup } from '../dictation/mobile-dictation-setup'

export interface VoiceSettingsOperations {
  load(): Promise<MobileSpeechSetup>
  configure(params: DictationConfigChange): Promise<MobileSpeechSetup>
  download(modelId: string): Promise<void>
  delete(modelId: string): Promise<MobileSpeechSetup>
}
