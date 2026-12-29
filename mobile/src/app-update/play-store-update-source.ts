import type { AppUpdateCheckResult, AppUpdateSource } from './app-update-source'

export const GOOGLE_PLAY_LISTING_URL = 'https://play.google.com/store/apps/details?id=dev.orca.app'

export function createPlayStoreUpdateSource(
  readAvailableVersionCode: () => Promise<number | null>,
  installedVersionCode: number | null
): AppUpdateSource {
  return {
    acceptsStored(update) {
      return (
        update.version === '' &&
        update.versionCode !== undefined &&
        update.url === GOOGLE_PLAY_LISTING_URL
      )
    },
    async check(_installedVersion, _signal): Promise<AppUpdateCheckResult> {
      if (installedVersionCode === null || !Number.isFinite(installedVersionCode)) {
        return { kind: 'current' }
      }
      const availableVersionCode = await readAvailableVersionCode()
      if (
        availableVersionCode !== null &&
        Number.isFinite(availableVersionCode) &&
        availableVersionCode > installedVersionCode
      ) {
        return {
          kind: 'available',
          version: '',
          versionCode: availableVersionCode,
          url: GOOGLE_PLAY_LISTING_URL
        }
      }
      return { kind: 'current' }
    }
  }
}
