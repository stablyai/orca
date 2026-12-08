import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Server, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import {
  indexOfRepoSearchText,
  toRepoSearchQuery,
  type RepoSearchQuery
} from '@/lib/workspace/catalog/repo-search'
import { useTranslate } from '@/i18n/use-translate'
import {
  projectFilterEntrySelection,
  type ProjectFilterEntry
} from '../../../../../../shared/sidebar-list/sections/project-filter-entries'
import { searchProjectEntries } from './project-filter-search'

// cmdk calls the filter once per row with the same search; prepare the query once per search string.
let lastSearch: { search: string; query: RepoSearchQuery } | null = null

function prepareProjectSearch(search: string): RepoSearchQuery {
  if (lastSearch?.search !== search) {
    lastSearch = { search, query: toRepoSearchQuery(search) }
  }
  return lastSearch.query
}

function projectCommandFilter(_value: string, search: string, keywords?: string[]): number {
  const query = prepareProjectSearch(search)
  if (!query.lower) {
    return 1
  }

  // A grouped row carries every host copy's path, so a search for any one of them finds it.
  const [displayName = '', ...paths] = keywords ?? []
  const displayNameIndex = indexOfRepoSearchText(displayName, query)
  if (displayNameIndex !== -1) {
    return 2 + 1 / (displayNameIndex + 1)
  }

  let bestPathScore = 0
  for (const path of paths) {
    const pathIndex = indexOfRepoSearchText(path, query)
    if (pathIndex !== -1) {
      bestPathScore = Math.max(bestPathScore, 1 + 1 / (pathIndex + 1))
    }
  }
  return bestPathScore
}

type SidebarProjectFilterPanelProps = {
  availableEntries: readonly ProjectFilterEntry[]
  selectedEntries: readonly ProjectFilterEntry[]
  selectedRepoIds: ReadonlySet<string>
  hasRepoFilter: boolean
  onSelectEntry: (entry: ProjectFilterEntry) => void
  onRemoveEntry: (entry: ProjectFilterEntry) => void
}

/** Mount search state with the submenu so reopening cannot inherit a stale query. */
export function SidebarProjectFilterPanel({
  availableEntries,
  selectedEntries,
  selectedRepoIds,
  hasRepoFilter,
  onSelectEntry,
  onRemoveEntry
}: SidebarProjectFilterPanelProps): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [highlightedKey, setHighlightedKey] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const searchLabel =
    selectedRepos.length > 0
      ? t('auto.components.sidebar.SidebarRepositoryFilterSection.5a273fbfce', 'Add project...')
      : t('auto.components.sidebar.SidebarRepositoryFilterSection.83a820fa71', 'Filter projects...')

  // Defer focus one frame until Radix’s root trap yields to the submenu; commit-time autofocus gets pulled back.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  const handleInputKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      // Keep search typing out of Radix menu typeahead.
      if (event.key === 'Backspace' && query === '' && selectedEntries.length > 0) {
        const lastEntry = selectedEntries.at(-1)
        if (lastEntry) {
          event.preventDefault()
          event.stopPropagation()
          onRemoveEntry(lastEntry)
        }
        return
      }

      if (event.key === 'Enter') {
        const highlightedEntry = availableEntries.find((entry) => entry.key === highlightedKey)
        const entry = highlightedEntry ?? searchProjectEntries(availableEntries, query)[0]
        if (entry) {
          event.preventDefault()
          event.stopPropagation()
          onSelectEntry(entry)
          setQuery('')
        }
        return
      }

      // Leave ArrowLeft to Radix at the start of the field so keyboard users can return to the parent menu.
      if (event.key === 'ArrowLeft') {
        const { selectionStart, selectionEnd } = event.currentTarget
        const caretAtStart = selectionStart === 0 && selectionEnd === 0
        if (!caretAtStart) {
          event.stopPropagation()
        }
        return
      }

      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        event.stopPropagation()
      }
    },
    [availableEntries, highlightedKey, onRemoveEntry, onSelectEntry, query, selectedEntries]
  )

  return (
    <Command
      filter={projectCommandFilter}
      onValueChange={setHighlightedKey}
      className="bg-transparent"
    >
      <SelectedProjectPills
        selectedEntries={selectedEntries}
        selectedRepoIds={selectedRepoIds}
        onRemoveEntry={onRemoveEntry}
      />
      <CommandInput
        ref={inputRef}
        placeholder={
          selectedEntries.length > 0
            ? t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.5a273fbfce',
                'Add project...'
              )
            : t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.83a820fa71',
                'Filter projects...'
              )
        }
        aria-label={searchLabel}
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleInputKeyDown}
        className="h-8 py-2 text-xs"
        wrapperClassName="mx-1 rounded-[7px] border border-border/70 px-2"
        iconClassName="h-3.5 w-3.5"
      />
      <CommandList className="max-h-48 py-1">
        <CommandEmpty className="py-4 text-[11px]">
          {hasRepoFilter
            ? t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.bbbc6e8e3b',
                'No unselected projects match'
              )
            : t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.4815c70605',
                'No projects match'
              )}
        </CommandEmpty>
        {availableEntries.map((entry) => {
          const selection = projectFilterEntrySelection(entry, selectedRepoIds)
          return (
            <CommandItem
              key={entry.key}
              value={entry.key}
              keywords={[entry.label, ...entry.paths]}
              onSelect={() => {
                onSelectEntry(entry)
                setQuery('')
              }}
              className="mx-1 my-0.5 items-center gap-2 rounded-[7px] px-2 py-1 text-[12px] leading-5 font-medium data-[selected=true]:bg-black/8 dark:data-[selected=true]:bg-white/14"
            >
              <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                <RepoBadgeLabel
                  name={entry.label}
                  color={entry.repo.badgeColor}
                  repo={entry.repo}
                  className="max-w-full"
                />
                {entry.allRemote && (
                  <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[9px] font-medium leading-none text-muted-foreground">
                    <Server className="size-2.5" />
                    {t('auto.components.sidebar.SidebarRepositoryFilterSection.2656053db4', 'SSH')}
                  </span>
                )}
              </span>
              {/* A per-host filter selected part of this project; picking the row completes it. */}
              {selection.partial && (
                <span className="shrink-0 text-[9px] leading-none text-muted-foreground">
                  {selection.selected}/{entry.repoIds.length}
                </span>
              )}
            </CommandItem>
          )
        })}
      </CommandList>
    </Command>
  )
}

function SelectedProjectPills({
  selectedEntries,
  selectedRepoIds,
  onRemoveEntry
}: {
  selectedEntries: readonly ProjectFilterEntry[]
  selectedRepoIds: ReadonlySet<string>
  onRemoveEntry: (entry: ProjectFilterEntry) => void
}) {
  const t = useTranslate()
  if (selectedEntries.length === 0) {
    return null
  }

  return (
    <div className="scrollbar-sleek mx-1 mb-1 flex max-h-16 flex-wrap gap-1 overflow-y-auto rounded-[7px] border border-border/70 bg-muted/25 p-1">
      {selectedEntries.map((entry) => {
        const selection = projectFilterEntrySelection(entry, selectedRepoIds)
        return (
          <Badge
            key={entry.key}
            variant="outline"
            className="h-5 max-w-full gap-1 border-border/70 bg-background px-1.5 py-0 text-[11px] font-medium"
          >
            <RepoBadgeLabel
              name={entry.label}
              color={entry.repo.badgeColor}
              repo={entry.repo}
              className="max-w-[8rem]"
            />
            {/* A filter saved per host selects only part of the project's copies. */}
            {selection.partial && (
              <span className="shrink-0 text-[9px] leading-none text-muted-foreground">
                {selection.selected}/{entry.repoIds.length}
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t(
                'auto.components.sidebar.SidebarRepositoryFilterSection.f10ca29601',
                'Remove {{value0}} filter',
                { value0: entry.label }
              )}
              className="-mr-1 size-4 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onRemoveEntry(entry)}
            >
              <X className="size-2.5" strokeWidth={2.5} />
            </Button>
          </Badge>
        )
      })}
    </div>
  )
}
