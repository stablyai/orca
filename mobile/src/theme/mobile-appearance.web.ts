import {
  askApp,
  onAppSettings,
  readAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { useSyncExternalStore } from 'react'
import type { MobileAppearancePreference } from './mobile-appearance'

export type { MobileAppearancePreference }

const read = (): MobileAppearancePreference => {
  const held = readAppSettings()?.appearance
  return held === 'light' || held === 'dark' ? held : 'system'
}

/** The app owns the theme: it repaints every page, and the phone's own keyboard and alerts, itself. */
export async function setMobileAppearancePreference(
  value: MobileAppearancePreference
): Promise<void> {
  await askApp({ action: 'set-appearance', value })
}

export function useMobileAppearancePreference(): MobileAppearancePreference {
  return useSyncExternalStore(onAppSettings, read)
}
