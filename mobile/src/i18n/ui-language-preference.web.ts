import { useSyncExternalStore } from 'react'
import { SUPPORTED_UI_LOCALES, type SupportedUiLocale } from '../../../src/shared/i18n/ui-locale'
import { UI_LANGUAGE_SYSTEM } from '../../../src/shared/i18n/ui-language'
import {
  askApp,
  onAppSettings,
  readAppSettings
} from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { readDeviceUiLocaleTags, resolveUiLocaleFromTags } from './system-ui-locale'
import type { MobileUiLanguagePreference } from './ui-language-preference'

export type { MobileUiLanguagePreference }

export function resolveMobileUiLocale(
  next: MobileUiLanguagePreference,
  deviceTags: readonly string[] = readDeviceUiLocaleTags()
): SupportedUiLocale {
  return next === UI_LANGUAGE_SYSTEM ? resolveUiLocaleFromTags(deviceTags) : next
}

const read = (): MobileUiLanguagePreference =>
  SUPPORTED_UI_LOCALES.find((locale) => locale === readAppSettings()?.language) ??
  UI_LANGUAGE_SYSTEM

/** The app owns the language and sends every page the one in use. */
export async function setMobileUiLanguagePreference(
  value: MobileUiLanguagePreference
): Promise<void> {
  await askApp({ action: 'set-language', value })
}

export function useMobileUiLanguagePreference(): MobileUiLanguagePreference {
  return useSyncExternalStore(onAppSettings, read)
}
