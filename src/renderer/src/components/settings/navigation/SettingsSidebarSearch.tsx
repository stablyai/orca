import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject
} from 'react'
import { Search, SearchX, X } from 'lucide-react'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'
import { RepoIconGlyph } from '../../repo/repo-icon'
import { BotAvatar } from '../../bots/BotAvatar'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { HighlightedText } from '../../worktree-jump/rows/worktree-jump-palette-row-content'
import {
  getSettingsSearchTitleMatchRanges,
  type SettingsSearchResult
} from './settings-search-results'

type SettingsSearchFieldProps = {
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchAutoFocus?: boolean
  query: string
  listboxId: string
  expanded: boolean
  activeOptionId: string | undefined
  onQueryChange: (query: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}

export function SettingsSearchField({
  searchInputRef,
  searchAutoFocus = false,
  query,
  listboxId,
  expanded,
  activeOptionId,
  onQueryChange,
  onKeyDown
}: SettingsSearchFieldProps): React.JSX.Element {
  const t = useTranslate()
  // The focus Settings opens with gets no ring; focus that comes back later from the keyboard does.
  const [showFocusRing, setShowFocusRing] = useState(!searchAutoFocus)

  return (
    <div className="px-3 pt-1 pb-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchInputRef}
          autoFocus={searchAutoFocus}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          variant="sidebarSearch"
          className="h-8"
          inset="sidebarSearchIcon"
          adornment={query === '' ? 'none' : 'clearButton'}
          focusFeedback={showFocusRing ? 'default' : 'border'}
          onPointerDown={() => setShowFocusRing(false)}
          // Leaving the app also blurs the field; coming back is not a new keyboard focus.
          onBlur={() => {
            if (document.hasFocus()) {
              setShowFocusRing(true)
            }
          }}
          placeholder={t('auto.components.settings.SettingsSidebar.dbceaa8840', 'Search settings')}
          aria-label={t('auto.components.settings.SettingsSidebar.dbceaa8840', 'Search settings')}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
        />
        {query !== '' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            // Keep focus in the field so a click on clear doesn't bring back the keyboard ring.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onQueryChange('')
              searchInputRef?.current?.focus()
            }}
            aria-label={t('settings.search.clear', 'Clear search')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2"
          >
            <X />
          </Button>
        ) : null}
      </div>
    </div>
  )
}

type SettingsSearchResultsListProps = {
  results: readonly SettingsSearchResult[]
  selectedIndex: number
  query: string
  listboxId: string
  getOptionId: (index: number) => string
  repoSectionById: ReadonlyMap<string, { repoIcon?: RepoIcon | null; badgeColor?: string }>
  projectSuffixes: ReadonlyMap<string, string>
  groupTitleById: ReadonlyMap<string, string>
  hiddenResultCount: number
  pending: boolean
  onClear: () => void
  onSelect: (result: SettingsSearchResult) => void
}

export function SettingsSearchResultsList({
  results: searchResults,
  selectedIndex: selectedResultIndex,
  query: searchQuery,
  listboxId,
  getOptionId,
  repoSectionById,
  projectSuffixes,
  groupTitleById,
  hiddenResultCount,
  pending,
  onClear,
  onSelect
}: SettingsSearchResultsListProps): React.JSX.Element {
  const t = useTranslate()
  const selectedRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // Refining a scrolled list can reset the cursor to the first option without an arrow key.
    if (!pending) {
      selectedRef.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [pending, searchQuery, selectedResultIndex])
  const titleMatchRanges = useMemo(
    () =>
      searchResults.map((result) => {
        const title =
          result.isPane && result.section.bot ? result.section.bot.name : result.entry.title
        return getSettingsSearchTitleMatchRanges(title, searchQuery)
      }),
    [searchResults, searchQuery]
  )
  return (
    <div className="min-h-0 flex-1 scroll-py-1 overflow-y-auto scrollbar-sleek pt-1 pb-4">
      {searchResults.length > 0 ? (
        <div
          id={listboxId}
          role="listbox"
          data-focus-behavior="page"
          aria-busy={pending}
          aria-label={t('settings.search.results', 'Settings search results')}
          className="space-y-0.5 ps-3 pe-[max(0px,calc(0.75rem_-_100cqi_+_100%))]"
        >
          {searchResults.map((result, index) => {
            const isSelected = index === selectedResultIndex
            const repoSection = repoSectionById.get(result.section.id)
            const bot = result.isPane ? result.section.bot : undefined
            const botHostLabel = bot ? result.section.botHostLabel : undefined
            const suffix = projectSuffixes.get(result.section.id)
            const contextLabel = result.isPane
              ? repoSection || result.section.group === 'repositories'
                ? t('auto.components.settings.SettingsSidebar.5c9669ff9c', 'Projects')
                : (groupTitleById.get(result.section.group) ?? result.section.title)
              : result.section.title
            const Icon = result.section.icon
            return (
              <button
                key={result.key}
                ref={isSelected ? selectedRef : undefined}
                id={getOptionId(index)}
                type="button"
                disabled={pending}
                role="option"
                tabIndex={-1}
                aria-selected={isSelected}
                data-current={isSelected ? 'true' : undefined}
                // Keep focus in the search field so arrows keep moving through results.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(result)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-md px-3 py-1.5 text-left outline-none transition-colors',
                  isSelected
                    ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground inset-ring inset-ring-worktree-sidebar-foreground/20 dark:inset-ring-worktree-sidebar-foreground/15'
                    : 'text-worktree-sidebar-foreground/85 hover:bg-worktree-sidebar-accent/60 hover:text-worktree-sidebar-foreground'
                )}
              >
                {repoSection ? (
                  <RepoIconGlyph
                    repoIcon={repoSection.repoIcon}
                    color={repoSection.badgeColor}
                    className="mt-0.5 size-4 shrink-0 text-worktree-sidebar-foreground/70"
                    iconClassName="size-3.5"
                  />
                ) : bot ? (
                  <BotAvatar bot={bot} className="mt-0.5 size-4 rounded-[4px] text-3xs" />
                ) : (
                  <Icon className={cn('mt-0.5 size-4 shrink-0', !isSelected && 'opacity-80')} />
                )}
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block text-[13px] leading-[18px]">
                    <HighlightedText
                      text={bot?.name ?? result.entry.title}
                      matchRanges={titleMatchRanges[index]}
                      highlightClassName="font-semibold text-worktree-sidebar-foreground"
                    />
                  </span>
                  <span className="block text-xs leading-4 text-worktree-sidebar-foreground/65">
                    {suffix && result.isPane ? null : contextLabel}
                    {botHostLabel ? (
                      <>
                        {' · '}
                        <HighlightedText
                          text={botHostLabel}
                          matchRanges={getSettingsSearchTitleMatchRanges(botHostLabel, searchQuery)}
                          highlightClassName="font-semibold text-worktree-sidebar-foreground"
                        />
                      </>
                    ) : null}
                    {suffix ? <span className="block font-mono text-2xs">{suffix}</span> : null}
                  </span>
                </span>
                {isSelected && !pending ? (
                  <span
                    aria-hidden
                    className={cn('inline-flex self-center', bot && '@max-[14rem]:hidden')}
                  >
                    <ShortcutKeyCombo keys={['↵']} size="compact" />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}
      {searchResults.length > 0 && hiddenResultCount > 0 ? (
        <p className="px-6 pt-3 text-xs text-muted-foreground">
          {t('settings.search.moreResults', '{{value0}} more · keep typing to narrow', {
            value0: hiddenResultCount
          })}
        </p>
      ) : null}
      {searchResults.length === 0 && !pending ? (
        <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-worktree-sidebar-foreground/75">
          <SearchX className="size-4" />
          <p role="status" className="line-clamp-3 text-[13px] wrap-anywhere">
            {t('settings.search.noResults', 'No settings match “{{value0}}”', {
              value0: ellipsizeCodeUnits(searchQuery.trim(), 48)
            })}
          </p>
          <Button type="button" variant="ghost-inset" size="sm" onClick={onClear}>
            {t('settings.search.clear', 'Clear search')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
