import type { SpeechModelManifest as Model, VoiceSettings } from '#shared/speech/speech-types'

export function recommendedLocalModel(catalog: Model[]): Model | undefined {
  return catalog.find((model) => model.provider === 'local' && model.recommended)
}

export function speechCatalogKey(voice: VoiceSettings, uiLanguage?: string): string {
  return JSON.stringify([voice.dictationLanguage, voice.speechGpu, uiLanguage])
}

const loading = new Map<string, Promise<Model[]>>()

export function loadSetupCatalog(key: string): Promise<Model[]> {
  const promise =
    loading.get(key) ??
    window.api.speech.getCatalog({ recommend: true }).finally(() => loading.delete(key))
  loading.set(key, promise)
  return promise
}
