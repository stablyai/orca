import type React from 'react'
import { createContext, useContext, useMemo } from 'react'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  foldSettingsSearchText,
  matchesSettingsSearch,
  type SettingsSearchEntry
} from '../search/settings-search'
import { getLocalizedSearchKeywordMap } from '../search/settings-search-keywords'

type SettingsSectionSearchIndex = {
  byTargetSectionId: ReadonlyMap<string, readonly SettingsSearchEntry[]>
  byFoldedTitle: ReadonlyMap<string, readonly SettingsSearchEntry[]>
  byFoldedDescription: ReadonlyMap<string, SettingsSearchEntry | null>
  englishToLocalized: ReadonlyMap<string, ReadonlySet<string>>
}

type SettingsSearchScopeValue = {
  index: SettingsSectionSearchIndex
  fallbackEntries: readonly SettingsSearchEntry[]
  childEntries?: readonly SettingsSearchEntry[]
}

type SettingsSectionSearchContextValue = {
  sectionIndex: SettingsSectionSearchIndex
  scope?: SettingsSearchScopeValue
}

const SettingsSectionSearchContext = createContext<SettingsSectionSearchContextValue | null>(null)

function appendEntry(
  map: Map<string, SettingsSearchEntry[]>,
  key: string,
  entry: SettingsSearchEntry
): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(entry)
  } else {
    map.set(key, [entry])
  }
}

function buildSettingsSectionSearchIndex(
  entries: readonly SettingsSearchEntry[],
  locale: string
): SettingsSectionSearchIndex {
  const byTargetSectionId = new Map<string, SettingsSearchEntry[]>()
  const byFoldedTitle = new Map<string, SettingsSearchEntry[]>()
  const byFoldedDescription = new Map<string, SettingsSearchEntry | null>()
  const englishToLocalized = new Map<string, Set<string>>()
  const localePairs = getLocalizedSearchKeywordMap(locale)

  for (const entry of entries) {
    // Skip pane-header entries that carry neither keywords nor a targetSectionId.
    if (!entry.keywords?.length && !entry.targetSectionId) {
      continue
    }
    if (entry.targetSectionId) {
      appendEntry(byTargetSectionId, entry.targetSectionId, entry)
    }
    const foldedTitle = foldSettingsSearchText(entry.title.trim())
    if (foldedTitle) {
      appendEntry(byFoldedTitle, foldedTitle, entry)
    }
    if (entry.description) {
      const foldedDescription = foldSettingsSearchText(entry.description.trim())
      if (foldedDescription) {
        byFoldedDescription.set(
          foldedDescription,
          byFoldedDescription.has(foldedDescription) ? null : entry
        )
      }
    }
    if (localePairs && localePairs.size > 0 && entry.keywords?.length) {
      const entryFoldedKeywords = new Set<string>()
      for (const keyword of entry.keywords) {
        const folded = foldSettingsSearchText(keyword.trim())
        if (folded) {
          entryFoldedKeywords.add(folded)
        }
      }
      for (const foldedKeyword of entryFoldedKeywords) {
        const localizedCandidates = localePairs.get(foldedKeyword)
        if (!localizedCandidates) {
          continue
        }
        for (const localized of localizedCandidates) {
          // Only bind pairs that co-occur on the same entry in this section, isolating homonyms.
          if (!entryFoldedKeywords.has(localized)) {
            continue
          }
          let localizedSet = englishToLocalized.get(foldedKeyword)
          if (!localizedSet) {
            localizedSet = new Set()
            englishToLocalized.set(foldedKeyword, localizedSet)
          }
          localizedSet.add(localized)
        }
      }
    }
  }

  return {
    byTargetSectionId,
    byFoldedTitle,
    byFoldedDescription,
    englishToLocalized
  }
}

function findDirectEntries(
  index: SettingsSectionSearchIndex | undefined,
  row: SettingsSearchEntry & { id?: string }
): SettingsSearchEntry | readonly SettingsSearchEntry[] | undefined {
  if (!index) {
    return undefined
  }
  if (row.id) {
    const byId = index.byTargetSectionId.get(row.id)
    if (byId?.length) {
      return byId
    }
  }
  const foldedTitle = foldSettingsSearchText(row.title.trim())
  if (foldedTitle) {
    const byTitle = index.byFoldedTitle.get(foldedTitle)
    if (byTitle?.length) {
      return byTitle
    }
  }
  if (row.description) {
    const foldedDescription = foldSettingsSearchText(row.description.trim())
    const byDescription = foldedDescription
      ? index.byFoldedDescription.get(foldedDescription)
      : undefined
    if (byDescription) {
      return byDescription
    }
  }
  return undefined
}

function expandRowKeywords(
  keywords: readonly string[] | undefined,
  scopeMap: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  sectionMap: ReadonlyMap<string, ReadonlySet<string>>
): string[] | null {
  if (!keywords?.length || ((!scopeMap || scopeMap.size === 0) && sectionMap.size === 0)) {
    return null
  }
  let expanded: string[] | null = null
  for (const keyword of keywords) {
    const folded = foldSettingsSearchText(keyword.trim())
    const localizedSet = folded ? (scopeMap?.get(folded) ?? sectionMap.get(folded)) : undefined
    if (!localizedSet?.size) {
      continue
    }
    expanded ??= [...keywords]
    expanded.push(...localizedSet)
  }
  return expanded
}

export function matchesSettingsSearchInSection(
  query: string,
  row: SettingsSearchEntry & { id?: string },
  context: SettingsSectionSearchContextValue | null
): boolean {
  if (matchesSettingsSearch(query, row)) {
    return true
  }
  if (!context) {
    return false
  }
  const directEntries =
    findDirectEntries(context.scope?.index, row) ?? findDirectEntries(context.sectionIndex, row)
  if (directEntries && matchesSettingsSearch(query, directEntries)) {
    return true
  }
  const expandedKeywords = expandRowKeywords(
    row.keywords,
    context.scope?.index.englishToLocalized,
    context.sectionIndex.englishToLocalized
  )
  if (
    expandedKeywords &&
    matchesSettingsSearch(query, {
      title: row.title,
      description: row.description,
      keywords: expandedKeywords
    })
  ) {
    return true
  }
  if (context.scope && !directEntries) {
    const { fallbackEntries, childEntries } = context.scope
    if (childEntries?.length && matchesSettingsSearch(query, childEntries)) {
      return false
    }
    if (fallbackEntries.length > 0 && matchesSettingsSearch(query, fallbackEntries)) {
      return true
    }
  }
  return false
}

export function useSettingsSectionSearchContext(): SettingsSectionSearchContextValue | null {
  return useContext(SettingsSectionSearchContext)
}

export function SettingsSectionSearchProvider({
  entries,
  children
}: {
  entries?: readonly SettingsSearchEntry[]
  children: React.ReactNode
}): React.JSX.Element {
  // Subscribe to translation scope so language/resource updates rebuild the section index.
  useTranslate()
  const locale = i18n.language
  const value = useMemo<SettingsSectionSearchContextValue | null>(() => {
    if (!entries?.length) {
      return null
    }
    return {
      sectionIndex: buildSettingsSectionSearchIndex(entries, locale)
    }
  }, [entries, locale])

  if (!value) {
    return <>{children}</>
  }
  return (
    <SettingsSectionSearchContext.Provider value={value}>
      {children}
    </SettingsSectionSearchContext.Provider>
  )
}

export function SettingsSearchScope({
  entries,
  childEntries,
  children
}: {
  entries: readonly SettingsSearchEntry[]
  childEntries?: readonly SettingsSearchEntry[]
  children: React.ReactNode
}): React.JSX.Element {
  useTranslate()
  const locale = i18n.language
  const parent = useContext(SettingsSectionSearchContext)
  const value = useMemo<SettingsSectionSearchContextValue>(() => {
    const combinedEntries = childEntries?.length ? [...entries, ...childEntries] : entries
    const scopeIndex = buildSettingsSectionSearchIndex(combinedEntries, locale)
    return {
      sectionIndex: parent?.sectionIndex ?? scopeIndex,
      scope: {
        index: scopeIndex,
        fallbackEntries: entries,
        childEntries
      }
    }
  }, [childEntries, entries, locale, parent])

  return (
    <SettingsSectionSearchContext.Provider value={value}>
      {children}
    </SettingsSectionSearchContext.Provider>
  )
}
