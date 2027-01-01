import { useDeferredValue, useMemo, useState, type KeyboardEvent } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  rankSettingsSearchResults,
  SETTINGS_SEARCH_RESULT_LIMIT,
  type SettingsSearchResult
} from './settings-search-results'

type SettingsSidebarSearch = {
  query: string
  isSearching: boolean
  /** The query `results` were ranked for; behind `query` while `pending`. */
  rankedQuery: string
  pending: boolean
  results: readonly SettingsSearchResult[]
  hiddenResultCount: number
  selectedIndex: number
  changeQuery: (query: string) => void
  pick: (result: SettingsSearchResult) => void
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}

/** Ranks the pages and settings matching the sidebar's query and moves the highlight through them. */
export function useSettingsSidebarSearch(
  candidates: readonly SettingsSearchResult[],
  onPick: (result: SettingsSearchResult) => void
): SettingsSidebarSearch {
  const query = useAppStoreKey('settingsSearchInputQuery')
  // Ranking follows the deferred query so a large catalog never blocks typing.
  const rankedQuery = useDeferredValue(query)
  const rankedResults = useMemo(
    () => rankSettingsSearchResults(rankedQuery, candidates),
    [candidates, rankedQuery]
  )
  const results = useMemo(
    () => rankedResults.slice(0, SETTINGS_SEARCH_RESULT_LIMIT),
    [rankedResults]
  )
  const isSearching = query.trim() !== ''
  const pending = rankedQuery !== query
  // The first result is highlighted until the user moves or picks, so Enter opens it.
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const indexOfSelection = (shown: readonly SettingsSearchResult[]): number =>
    Math.max(
      0,
      shown.findIndex((result) => result.key === selectedKey)
    )

  const pick = (result: SettingsSearchResult): void => {
    setSelectedKey(result.key)
    onPick(result)
  }
  const changeQuery = (next: string): void => {
    appStoreActions.setSettingsSearchQuery(next)
    setSelectedKey(null)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Escape' && query !== '') {
      // Keep the page-level Escape from closing Settings while clearing search.
      event.preventDefault()
      changeQuery('')
      return
    }
    if (!isSearching || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      return
    }
    // Fast typists can submit before the deferred ranking catches up.
    const current = pending
      ? rankSettingsSearchResults(query, candidates).slice(0, SETTINGS_SEARCH_RESULT_LIMIT)
      : results
    const count = current.length
    if (!count) {
      return
    }
    event.preventDefault()
    const index = indexOfSelection(current)
    if (event.key === 'Enter') {
      pick(current[index])
      return
    }
    const nextIndex = (index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
    setSelectedKey(current[nextIndex].key)
  }

  return {
    query,
    isSearching,
    rankedQuery,
    pending,
    results,
    hiddenResultCount: rankedResults.length - results.length,
    selectedIndex: indexOfSelection(results),
    changeQuery,
    pick,
    handleKeyDown
  }
}
