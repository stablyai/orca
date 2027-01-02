import type { Translate } from '../i18n/mobile-i18n'

// The wire keeps `provider: 'openai'` for every cloud model, so the id tells them apart.
export function isDeepgramModel(modelId: string): boolean {
  return modelId.startsWith('deepgram-')
}

export function cloudModelServiceLabel(modelId: string): string {
  return isDeepgramModel(modelId) ? 'Deepgram API' : 'OpenAI API'
}

// Keep copy short and host-neutral: the paired computer may be a headless server.
export function cloudModelNeedsKey(modelId: string, t: Translate): string {
  return isDeepgramModel(modelId)
    ? t('dictation.setup.cloudModelNeedsDeepgramKey', 'Needs a Deepgram key')
    : t('dictation.setup.cloudModelNeedsKey', 'Needs an OpenAI key')
}
