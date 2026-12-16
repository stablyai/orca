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

/**
 * A linked module on Android is the Wear Data Layer bridge, but only one that reports presence. A binary
 * built before the bridge links a no-op there, which has no `watchAvailable`: opening host RPC for it
 * would poll every host into nothing. iOS has never reported presence and stays on.
 */
export function watchLinkEnabled(
  os: string,
  nativeModule: unknown,
  watchPresent: boolean
): boolean {
  if (nativeModule == null || !watchPresent) {
    return false
  }
  if (os === 'ios') {
    return true
  }
  return (
    os === 'android' && typeof (nativeModule as WatchPresenceModule).watchAvailable === 'function'
  )
}
