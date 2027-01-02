import React from 'react'
import { Search, X } from 'lucide-react'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { formatKeybindingList } from '#shared/keybindings/formatting'
import {
  buildKeybindingSearchMatcher,
  isModifierSearchName,
  isWholeChordSearch
} from '#shared/keybindings/search-query'
import type { KeybindingDefinition } from '#shared/keybindings/types'
import { cn } from '../../../lib/class-names'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import type { ShortcutTerminalStatus } from './shortcut-terminal-status'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { foldDottedI } from '#shared/palette-match/normalized-text'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import {
  isSettingsSearchQueryTooLarge,
  matchesSettingsSearch,
  type SettingsSearchEntry
} from '../search/settings-search'
import { matchesExactSettingsSearchTerm } from '../search/settings-search-exact-term'
import { getShortcutsPaneTitleSearchEntry } from './shortcuts-search'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

export type ShortcutFilter = 'all' | 'modified' | 'unassigned' | 'conflicts'

export type ShortcutRowModel = {
  item: KeybindingDefinition
  groupTitle: string
  effective: readonly string[]
  modified: boolean
  clearOnly: boolean
  warnings: readonly string[]
  terminalStatus?: ShortcutTerminalStatus
}

export type ShortcutRowsByGroup = {
  title: string
  rows: ShortcutRowModel[]
}

const SHORTCUT_FILTER_LABELS: Record<ShortcutFilter, () => string> = {
  all: () => translate('auto.components.settings.ShortcutFilterRail.filterAll', 'All'),
  modified: () => translate('auto.components.settings.ShortcutCommandBlock.287e07ddde', 'Modified'),
  unassigned: () =>
    translate('auto.components.settings.ShortcutFilterRail.filterUnassigned', 'Unassigned'),
  conflicts: () =>
    translate('auto.components.settings.ShortcutFilterRail.filterConflicts', 'Conflicts')
}

export const SHORTCUT_LOCAL_SEARCH_QUERY_MAX_BYTES = 2 * 1024

export function isShortcutLocalSearchQueryTooLarge(
  query: string,
  maxBytes = SHORTCUT_LOCAL_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function normalizeShortcutLocalSearchQuery(query: string): string | null {
  if (isShortcutLocalSearchQueryTooLarge(query)) {
    return null
  }
  return foldDottedI(query.trim().toLowerCase())
}

export function getShortcutSearchEntry(row: ShortcutRowModel): SettingsSearchEntry {
  return {
    title: row.item.title,
    description: translate(
      'auto.components.settings.ShortcutFilterRail.1d5634ba31',
      '{{value0}} shortcut',
      { value0: row.groupTitle }
    ),
    keywords: [...row.item.searchKeywords]
  }
}

/** Preserves all rows for exact pane aliases and filters other queries to matching commands. */
export function buildShortcutGlobalSearchMatcher(
  rows: readonly ShortcutRowModel[],
  searchQuery: string
): (row: ShortcutRowModel) => boolean {
  if (isSettingsSearchQueryTooLarge(searchQuery)) {
    return () => false
  }
  if (matchesExactSettingsSearchTerm(searchQuery, getShortcutsPaneTitleSearchEntry())) {
    return () => true
  }

  const rowMatches = (row: ShortcutRowModel): boolean =>
    matchesSettingsSearch(searchQuery, getShortcutSearchEntry(row))
  return rows.some(rowMatches) ? rowMatches : () => true
}

export function matchesShortcutFilter(row: ShortcutRowModel, filter: ShortcutFilter): boolean {
  switch (filter) {
    case 'modified':
      return row.modified
    case 'unassigned':
      return row.effective.length === 0
    case 'conflicts':
      return row.warnings.length > 0
    case 'all':
      return true
  }
}

export function buildShortcutLocalSearchMatcher(
  rows: readonly ShortcutRowModel[],
  query: string,
  platform: NodeJS.Platform
): (row: ShortcutRowModel) => boolean {
  if (!query) {
    return () => true
  }
  if (isShortcutLocalSearchQueryTooLarge(query)) {
    return () => false
  }
  const words = toSearchWords(query)
  // `command` alone is on half the shortcuts, so titles that contain the word win over keys.
  const searchesKeys =
    !isModifierSearchName(query, platform) ||
    !rows.some((row) => foldDottedI(row.item.title.toLowerCase()).includes(query))
  const matchesKeys = searchesKeys ? buildKeybindingSearchMatcher(query, platform) : () => false
  // Why: `Ctrl+A` is a substring of the label `Ctrl+Alt+C`; a whole chord matches by key identity only.
  const searchesLabels = !isWholeChordSearch(query, platform)
  return (row) => {
    const searchableText = foldSearchText(
      [row.item.title, row.item.id, row.groupTitle, ...row.item.searchKeywords].join(' ')
    )
    return (
      words.every((word) => includesComposedSearchText(searchableText, word)) ||
      // By word, `ctrl k` would list every Ctrl shortcut with a k in its name.
      (searchesLabels &&
        foldDottedI(formatKeybindingList(row.effective, platform).toLowerCase()).includes(query)) ||
      // Labels show glyphs (⌘⇧R), so typed names like `cmd+shift+r` need the keybinding parser.
      matchesKeys(row.item.id, row.effective)
    )
  }
}

export function ShortcutFilterRail({
  searchInputRef,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  filterCounts,
  action
}: {
  searchInputRef: React.RefObject<HTMLInputElement | null>
  query: string
  onQueryChange: (value: string) => void
  filter: ShortcutFilter
  onFilterChange: (value: ShortcutFilter) => void
  filterCounts: Record<ShortcutFilter, number>
  action: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const filters = (Object.keys(SHORTCUT_FILTER_LABELS) as ShortcutFilter[]).map((id) => ({
    id,
    label: SHORTCUT_FILTER_LABELS[id](),
    count: filterCounts[id]
  }))

  return (
    <div className="flex shrink-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="relative min-w-0 flex-[1_1_14rem]">
          <label htmlFor="shortcut-filter-search" className="sr-only">
            {t('auto.components.settings.ShortcutFilterRail.02dc7d4251', 'Find shortcuts')}
          </label>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            id="shortcut-filter-search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t(
              'auto.components.settings.ShortcutFilterRail.f733c4b89f',
              'Search command or keys'
            )}
            className="h-8"
            variant="search"
            inset="leadingIcon"
            adornment={query ? 'trailing' : 'none'}
            focusFeedback="border"
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t(
                'auto.components.settings.ShortcutFilterRail.df8466f3fc',
                'Clear shortcut search'
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onQueryChange('')
                searchInputRef.current?.focus({ preventScroll: true })
              }}
              className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
        {action}
      </div>

      <nav
        aria-label={t(
          'auto.components.settings.ShortcutFilterRail.8a1e78c14b',
          'Shortcut status filters'
        )}
        className="flex flex-wrap items-center gap-1 @max-[310px]/shortcuts:grid @max-[310px]/shortcuts:grid-cols-2"
      >
        {filters.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={filter === option.id}
            onClick={() => onFilterChange(option.id)}
            className={cn(
              'flex min-w-0 items-center gap-1.5 rounded-md px-2.5 py-1 @max-[370px]/shortcuts:px-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring/50',
              filter === option.id
                ? 'bg-accent font-medium text-accent-foreground'
                : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
            )}
          >
            <span className="min-w-0 wrap-anywhere">{option.label}</span>
            <span className="text-2xs tabular-nums text-muted-foreground">{option.count}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
