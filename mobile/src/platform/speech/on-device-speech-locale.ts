import { readDeviceUiLocaleTags } from '../../i18n/system-ui-locale'

// The phone's first language, read the same way in the shell's settings and the page, so both ask about one locale.
export function phoneSpeechLocale(): string | undefined {
  return readDeviceUiLocaleTags()[0]
}

export function onDeviceSpeechLocale(): string {
  return phoneSpeechLocale() ?? 'en-US'
}
