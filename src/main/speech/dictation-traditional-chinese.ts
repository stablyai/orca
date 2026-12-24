import { UI_LANGUAGE_CHINESE_TRADITIONAL, UI_LANGUAGE_SYSTEM } from '../../shared/i18n/ui-language'
import { resolveUiLocale } from '../../shared/i18n/ui-locale'
import type { DictationTextSettings } from '../../shared/speech/dictation/dictation-text-pipeline'
import {
  DICTATION_LANGUAGE_AUTO,
  DICTATION_LANGUAGE_TRADITIONAL_CHINESE
} from '../../shared/speech/models/dictation-language'
import type { SpeechModelManifest } from '../../shared/speech/speech-types'
import { getSpeechHostSystemLocale } from './speech-runtime-service'

type Convert = (text: string) => string
let converter: Convert | undefined

async function loadConverter(): Promise<Convert | undefined> {
  try {
    const { Converter } = await import('opencc-js/cn2t')
    if (!converter) {
      // Convert the script without replacing the speaker's vocabulary (文件 should stay 文件).
      const convert = Converter({ from: 'cn', to: 'tw' })
      converter = (text) =>
        /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
          ? convert(text)
          : text
    }
    return converter
  } catch (error) {
    console.warn('[speech] Traditional Chinese conversion unavailable:', error)
    return undefined
  }
}

export function dictationConverterFor(
  model: SpeechModelManifest | undefined,
  settings: Partial<DictationTextSettings> | undefined
): Convert | undefined | Promise<Convert | undefined> {
  if (!model?.languages.includes('zh')) {
    return undefined
  }
  const language = settings?.dictationLanguage || DICTATION_LANGUAGE_AUTO
  if (language === DICTATION_LANGUAGE_AUTO) {
    const ui = settings?.uiLanguage ?? UI_LANGUAGE_SYSTEM
    const system = ui === UI_LANGUAGE_SYSTEM ? getSpeechHostSystemLocale() : undefined
    if (resolveUiLocale(ui, system) !== UI_LANGUAGE_CHINESE_TRADITIONAL) {
      return undefined
    }
  } else if (language !== DICTATION_LANGUAGE_TRADITIONAL_CHINESE) {
    return undefined
  }
  return converter ?? loadConverter()
}
