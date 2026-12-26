// The page asks the WebView, which reports the phone's own language list; expo-localization stays out of the page bundle.
export function phoneSpeechLocale(): string | undefined {
  return globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language
}

// The page has no storage: it sends the phone's locale and the shell swaps in the phone's Language choice.
export function onDeviceSpeechLocale(): string {
  return phoneSpeechLocale() ?? 'en-US'
}
