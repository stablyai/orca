import { matchUiLocaleParts, type SupportedUiLocale } from '#shared/i18n/ui-locale'
import { readDeviceUiLocaleTags } from './system-ui-locale'
import { intlLocaleFor } from './ui-intl-locale'
import { useMobileUiLocale } from './use-mobile-translation'

// Expected writing script per UI locale; an explicit mismatched script drops the device region.
const UI_LOCALE_SCRIPT: Record<SupportedUiLocale, string> = {
  en: 'latn',
  de: 'latn',
  es: 'latn',
  fr: 'latn',
  ja: 'jpan',
  ko: 'kore',
  pt: 'latn',
  ru: 'cyrl',
  tr: 'latn',
  zh: 'hans',
  'zh-Hant': 'hant'
}

function parsePrimaryLocaleTag(tag: string): {
  language: string
  script: string | null
  region: string | null
} | null {
  const [language, ...subtags] = tag.trim().replace(/_/g, '-').split('-')
  if (!/^[a-z]{2,3}$/i.test(language ?? '')) {
    return null
  }
  const script = subtags[0] && /^[a-z]{4}$/i.test(subtags[0]) ? subtags[0] : null
  const regionCandidate = subtags[script ? 1 : 0]
  const region =
    regionCandidate && /^(?:[a-z]{2}|\d{3})$/i.test(regionCandidate) ? regionCandidate : null
  return { language, script, region }
}

/** Preserve primary device region for date/time formatting when language and script match. */
export function resolveMobileDateTimeLocale(
  uiLocale: SupportedUiLocale,
  deviceTags: readonly string[] = readDeviceUiLocaleTags()
): string {
  const fallback = intlLocaleFor(uiLocale)
  const primary = deviceTags[0]
  if (!primary) {
    return fallback
  }
  const parts = parsePrimaryLocaleTag(primary)
  if (!parts?.region || matchUiLocaleParts(parts) !== uiLocale) {
    return fallback
  }
  if (parts.script !== null && parts.script.toLowerCase() !== UI_LOCALE_SCRIPT[uiLocale]) {
    return fallback
  }
  const base = uiLocale === 'zh' ? 'zh-Hans' : uiLocale
  return `${base}-${parts.region.toUpperCase()}`
}

export function useMobileDateTimeLocale(): string {
  return resolveMobileDateTimeLocale(useMobileUiLocale())
}
