import { i18n, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { foldSettingsSearchText } from './settings-search'

export type SearchKeywordSpec = {
  key: string
  fallback: string
  /** Extra English aliases kept when UI is localized (brands, acronyms). */
  aliases?: string[]
  /** When true, only the fallback/aliases are indexed — no localized variant. */
  englishOnly?: boolean
}

// Per-locale English -> localized keyword map so section-scoped row filtering survives A -> B -> A switches.
const localizedKeywordsByLocale = new Map<string, Map<string, Set<string>>>()

const clearLocalizedKeywordsForLocale = (language: string): void => {
  localizedKeywordsByLocale.delete(language)
}
i18n.store.on('added', clearLocalizedKeywordsForLocale)
i18n.store.on('removed', clearLocalizedKeywordsForLocale)

function recordLocalizedSearchKeyword(
  locale: string,
  localized: string,
  fallback: string,
  aliases?: readonly string[]
): void {
  const foldedLocalized = foldSettingsSearchText(localized.trim())
  if (!foldedLocalized) {
    return
  }
  let localeMap = localizedKeywordsByLocale.get(locale)
  if (!localeMap) {
    localeMap = new Map()
    localizedKeywordsByLocale.set(locale, localeMap)
  }
  const englishTerms = aliases ? [fallback, ...aliases] : [fallback]
  for (const term of englishTerms) {
    const foldedTerm = foldSettingsSearchText(term.trim())
    if (!foldedTerm || foldedTerm === foldedLocalized) {
      continue
    }
    let localizedSet = localeMap.get(foldedTerm)
    if (!localizedSet) {
      localizedSet = new Set()
      localeMap.set(foldedTerm, localizedSet)
    }
    localizedSet.add(foldedLocalized)
  }
}

export function getLocalizedSearchKeywordMap(
  locale: string = i18n.language
): ReadonlyMap<string, ReadonlySet<string>> | undefined {
  return localizedKeywordsByLocale.get(locale)
}

// Index localized copy alongside English aliases users still type.
export function translateSearchKeyword(
  key: string,
  fallback: string,
  options?: Omit<SearchKeywordSpec, 'key' | 'fallback'>,
  t: Translate = translate
): string[] {
  if (options?.englishOnly || i18n.language === 'en') {
    return uniqueKeywords([fallback, ...(options?.aliases ?? [])])
  }

  const localized = t(key, fallback)
  recordLocalizedSearchKeyword(i18n.language, localized, fallback, options?.aliases)
  return uniqueKeywords([localized, fallback, ...(options?.aliases ?? [])])
}

export type SearchKeywordTranslator = (
  key: string,
  fallback: string,
  options?: Omit<SearchKeywordSpec, 'key' | 'fallback'>
) => string[]

/** translateSearchKeyword bound to a render's `t`; name the result translateSearchKeyword so catalog extraction still sees its keys. */
export function searchKeywordTranslator(t: Translate = translate): SearchKeywordTranslator {
  return (key, fallback, options) => translateSearchKeyword(key, fallback, options, t)
}

export function searchKeywords(terms: (string | SearchKeywordSpec)[], t?: Translate): string[] {
  return uniqueKeywords(
    terms.flatMap((term) => {
      if (typeof term === 'string') {
        return [term]
      }
      return translateSearchKeyword(term.key, term.fallback, term, t)
    })
  )
}

export function uniqueKeywords(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}
