import { requireOptionalNativeModule } from 'expo-modules-core'

export type OrcaPlayStorePresenceModule = {
  /** Whether the Google Play Store app is installed and enabled. */
  isPlayStoreInstalled(): boolean
  /** Whether the Play Store installed this app, so Play delivers its updates. */
  isInstalledByPlayStore(): boolean
  /** The newer Android versionCode Google Play offers, or null when up to date. */
  getAvailablePlayUpdateVersionCode(): Promise<number | null>
}

/** Null off Android and in a binary built before the module existed. */
export const OrcaPlayStorePresence =
  requireOptionalNativeModule<OrcaPlayStorePresenceModule>('OrcaPlayStorePresence')
