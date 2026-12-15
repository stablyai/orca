/** Notification actions are iOS-only until Android ships its own, so this gates the prompt category. */
export function watchGatewayEnabled(os: string, nativeModule: unknown): boolean {
  return os === 'ios' && nativeModule != null
}

type WatchPresenceModule = { watchAvailable?: () => boolean }

/**
 * Whether a watch with the Orca app is paired. A module that cannot tell (iOS today) reports
 * nothing, and the gateway stays on for it, as before. Android reports through the Wear Data Layer.
 */
export function initialWatchPresence(nativeModule: WatchPresenceModule | null): boolean {
  return nativeModule?.watchAvailable ? nativeModule.watchAvailable() : true
}

/** A linked module on Android is the Wear Data Layer bridge. Without a watch there is nothing to serve. */
export function watchLinkEnabled(
  os: string,
  nativeModule: unknown,
  watchPresent: boolean
): boolean {
  return (os === 'ios' || os === 'android') && nativeModule != null && watchPresent
}
