// The WebView's region can differ from the phone's, so the shell uses its own locale; older shells use this one.
export function phoneSpeechLocale(): string | undefined {
  return globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language
}

export function onDeviceSpeechLocale(): string {
  return phoneSpeechLocale() ?? 'en-US'
}
