import { readDeviceUiLocaleTags } from '../../i18n/system-ui-locale'
import { DICTATION_LANGUAGE_PHONE, speechLocaleFor } from './dictation-language-choice'

// The phone's first language. The shell uses it for settings and dictation, even when a page's WebView reports another region.
export function phoneSpeechLocale(): string | undefined {
  return readDeviceUiLocaleTags()[0]
}

// The locale for the phone's Language choice; Phone language follows the phone's first language.
export function onDeviceSpeechLocale(language: string = DICTATION_LANGUAGE_PHONE): string {
  return speechLocaleFor(language, phoneSpeechLocale())
}
