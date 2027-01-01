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
import { foldDottedI } from '#shared/palette-match/normalized-text'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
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

// Title-only sidebar queries can select the pane without matching rows; keep all rows rather than blanking it.
export function buildShortcutGlobalSearchMatcher(
  rows: readonly ShortcutRowModel[],
  searchQuery: string
): (row: ShortcutRowModel) => boolean {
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
  // `command` alone is on half the shortcuts, so titles that contain the word win over keys.
  const searchesKeys =
    !isModifierSearchName(query, platform) ||
    !rows.some((row) => foldDottedI(row.item.title.toLowerCase()).includes(query))
  const matchesKeys = searchesKeys ? buildKeybindingSearchMatcher(query, platform) : () => false
  // Why: `Ctrl+A` is a substring of the label `Ctrl+Alt+C`; a whole chord matches by key identity only.
  const searchesLabels = !isWholeChordSearch(query, platform)
  return (row) => {
    const searchableText = [
      row.item.title,
      row.item.id,
      row.groupTitle,
      ...row.item.searchKeywords,
      ...(searchesLabels ? [formatKeybindingList(row.effective, platform)] : [])
    ]
    return (
      searchableText.some((value) => foldDottedI(value.toLowerCase()).includes(query)) ||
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
  visibleCount,
  totalCount
}: {
  searchInputRef: React.RefObject<HTMLInputElement | null>
  query: string
  onQueryChange: (value: string) => void
  filter: ShortcutFilter
  onFilterChange: (value: ShortcutFilter) => void
  filterCounts: Record<ShortcutFilter, number>
  visibleCount: number
  totalCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const filters = (Object.keys(SHORTCUT_FILTER_LABELS) as ShortcutFilter[]).map((id) => ({
    id,
    label: SHORTCUT_FILTER_LABELS[id](),
    count: filterCounts[id]
  }))

  return (
    <aside className="flex min-h-0 flex-col gap-5 @min-[720px]/shortcuts:h-full">
      <div className="shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="shortcut-filter-search" className="text-xs font-medium">
            {t('auto.components.settings.ShortcutFilterRail.02dc7d4251', 'Find shortcuts')}
          </label>
          <span className="text-[11px] text-muted-foreground">
            {visibleCount}/{totalCount}
          </span>
        </div>
        <div className="relative">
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
            className="h-8 pl-8 pr-8 text-sm"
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
      </div>

      <nav
        aria-label={t(
          'auto.components.settings.ShortcutFilterRail.8a1e78c14b',
          'Shortcut status filters'
        )}
        className="shrink-0 space-y-2"
      >
        <p className="text-[11px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">
          {t('auto.components.settings.ShortcutFilterRail.28b63545bf', 'Status')}
        </p>
        <div className="grid gap-1 @min-[310px]/shortcuts:@max-[720px]/shortcuts:grid-cols-2">
          {filters.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => onFilterChange(option.id)}
              className={cn(
                'flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                filter === option.id
                  ? 'bg-accent font-medium text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              <span className="truncate">{option.label}</span>
              <span className="text-[11px] tabular-nums opacity-80">{option.count}</span>
            </button>
          ))}
        </div>
      </nav>
    </aside>
  )
}
