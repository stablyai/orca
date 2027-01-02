import type { DictationTextSettings } from '#shared/speech/dictation/dictation-text-pipeline'
import { DICTATION_LANGUAGE_AUTO } from '#shared/speech/models/dictation-language'
import {
  appSpeechLanguage,
  expectedSpeechLanguage,
  speechModelRatingLanguage
} from '#shared/speech/models/speech-model-quality'
import type { SpeechModelManifest } from '#shared/speech/speech-types'
import { getSpeechHostSystemLocale } from './speech-runtime-service'

/** The dictation language to run `model` with: a language-specific model can't take Auto-detect. */
export function hostDictationLanguage(
  model: SpeechModelManifest | undefined,
  settings: Partial<Pick<DictationTextSettings, 'dictationLanguage' | 'uiLanguage'>> | undefined
): string | undefined {
  if (!model?.languageSpecific) {
    return settings?.dictationLanguage
  }
  const { dictationLanguage, uiLanguage } = settings ?? {}
  const detecting = !dictationLanguage || dictationLanguage === DICTATION_LANGUAGE_AUTO
  return expectedSpeechLanguage(
    model,
    speechModelRatingLanguage(dictationLanguage, getSpeechHostSystemLocale(), uiLanguage),
    detecting ? appSpeechLanguage(uiLanguage) : undefined
  )
}
