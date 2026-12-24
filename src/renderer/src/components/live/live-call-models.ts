import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { SpeechModelManifest } from '#shared/speech/speech-types'
import { loadSpeechCatalog } from '../dictation/speech-model-update-check'

export function useSpeechCatalog(): readonly SpeechModelManifest[] {
  const [catalog, setCatalog] = useState<readonly SpeechModelManifest[]>([])
  useEffect(() => {
    let current = true
    void loadSpeechCatalog().then((models) => current && setCatalog(models))
    return () => {
      current = false
    }
  }, [])
  return catalog
}

/** A call shows words while they are spoken only when the model runs here; a cloud model answers per pause. */
export function liveCallShowsTextWhileSpeaking(model: SpeechModelManifest): boolean {
  return model.provider === 'local'
}

/** Where the call's audio goes with this model. */
export function liveCallAudioDestination(model: SpeechModelManifest): string {
  if (model.provider === 'local') {
    return translate('components.live-call.audio.local', 'On this device')
  }
  return model.provider === 'openai'
    ? translate('components.live-call.audio.openai', 'Audio goes to OpenAI')
    : translate('components.live-call.audio.provider', 'Audio goes to your provider')
}
