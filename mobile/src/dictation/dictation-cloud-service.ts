import type { MobileSpeechModel } from './mobile-dictation-setup'

/** Where a cloud model's audio goes, for its row; hosts before Soniox only had OpenAI-style services. */
export function cloudModelServiceLabel(model: Pick<MobileSpeechModel, 'cloudService'>): string {
  return model.cloudService === 'soniox' ? 'Soniox' : 'OpenAI API'
}
