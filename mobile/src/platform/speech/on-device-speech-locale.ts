import { readDeviceUiLocaleTags } from '../../i18n/system-ui-locale'

// The phone's first language. The shell uses it for settings and dictation, even when a page's WebView reports another region.
export function phoneSpeechLocale(): string | undefined {
  return readDeviceUiLocaleTags()[0]
}

export function onDeviceSpeechLocale(): string {
  return phoneSpeechLocale() ?? 'en-US'
}
