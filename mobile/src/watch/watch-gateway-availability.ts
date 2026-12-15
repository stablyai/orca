/** Notification actions are iOS-only until Android ships its own, so this gates the prompt category. */
export function watchGatewayEnabled(os: string, nativeModule: unknown): boolean {
  return os === 'ios' && nativeModule != null
}

/** A linked module on Android is the Wear Data Layer bridge, so the gateway runs there too. */
export function watchLinkEnabled(os: string, nativeModule: unknown): boolean {
  return (os === 'ios' || os === 'android') && nativeModule != null
}
