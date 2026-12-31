import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { botRefKey } from '@/lib/bot-hosts'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { holdSidebarBotsHeightForSearch } from '@/components/sidebar/SidebarBotsSplit'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { createBotSidebarSearchIndex } from '#shared/bots/sidebar/bot-sidebar-search'
import type { BotSearchStatus } from '#shared/bots/sidebar/bot-search-status'
import { getBotPurpose, useBotPurposeReader } from '../create/bot-purpose-cache'
import { refreshBotPurposes, useKnownBotPurposes } from '../create/use-bot-purposes'
import {
  BotSearchResultRow,
  useBotSearchMenuActions,
  type BotSearchEntry,
  type BotSearchResultMenuActions
} from './rows/BotSearchResultRow'
import { useBotSearchViewport } from './use-bot-search-viewport'
import { setBotSidebarSearchHasQuery } from './reveal-bot-sidebar-row'
import { BotSidebarFilterHint } from './BotSidebarFilterHint'
import { BotSearchStatusMenu } from './BotSearchStatusMenu'
import { useBotSearchStatusFilter } from './use-bot-search-status-filter'
import type { BotSidebarSearchState } from './use-bot-sidebar-search'

// Debounce what a screen reader hears, not the filtering, so typing isn't read out letter by letter.
const ANNOUNCE_DELAY_MS = 400

/** The Bots header's search toggle: it opens the field under the header, and closes it again. */
export function BotSidebarSearchButton({
  open,
  onToggle,
  buttonRef
}: {
  open: boolean
  onToggle: () => void
  buttonRef: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.search.open', 'Search bots')
  const unified = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && settings?.experimentalUnifiedSidebar === true
  )
  return (
    // No tooltip while open, so it never covers the field.
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          // Filled while the field is open (aria-expanded), as a pressed toggle.
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          aria-label={label}
          aria-expanded={open}
          data-bot-sidebar-search-toggle=""
          onClick={onToggle}
        >
          {unified ? (
            <Search className="size-3.5" />
          ) : (
            <Search className="size-3.5" strokeWidth={2.25} />
          )}
        </Button>
      </TooltipTrigger>
      {!open ? (
        <TooltipContent side="bottom" sideOffset={6}>
          {label}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

type SearchPanelProps = {
  /** The entries the list shows, in its order. */
  entries: readonly BotSearchEntry[]
  /** Every entry, filters ignored, to tell about hidden paused bots that match. */
  allEntries: readonly BotSearchEntry[]
  bots: readonly Bot[]
  onRenameEntry: (entryId: string) => void
  onManageGroupMembers: (group: BotGroup) => void
}

/** Holds the Bots list in one place whether or not search is open, so typing never remounts its rows or chats. */
export function BotSidebarSearchHost({
  search,
  isDragArmed,
  panel,
  fillHeight = false,
  children
}: {
  search: BotSidebarSearchState
  isDragArmed: () => boolean
  panel: SearchPanelProps
  fillHeight?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { open, showingResults, setHasQuery, regionRef, select, supersede, cancel } = search
  const { menuActions, shareDialog } = useBotSearchMenuActions(panel)
  // Cmd+K leaves the list alone while it is hidden behind results.
  useEffect(() => {
    setBotSidebarSearchHasQuery(showingResults)
    return () => setBotSidebarSearchHasQuery(false)
  }, [showingResults])
  return (
    <div
      ref={regionRef}
      // With a query it fills the held section, so an empty result can center in it. Not while the
      // list shows: growing around the list as it reappears would clamp the scroll position it kept.
      className={cn('flex min-h-0 flex-col', fillHeight ? 'flex-1' : showingResults && 'grow')}
      onBlur={(event) => {
        // Focus moved to something else: a result still opening leaves the search alone.
        const next = event.relatedTarget
        if (open && (!(next instanceof Node) || !event.currentTarget.contains(next))) {
          supersede()
        }
      }}
      onKeyDown={(event) => {
        if (
          !open ||
          event.defaultPrevented ||
          event.key !== 'Escape' ||
          isDragArmed() ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        ) {
          return
        }
        const target = event.target
        if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
          return
        }
        // Nested editors and portaled menus own their Esc; ordinary rows cancel the search.
        const editor = target.closest(
          'input, textarea, [contenteditable]:not([contenteditable="false"])'
        )
        if (editor && !editor.matches('[data-bot-sidebar-search] input[type="search"]')) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }}
    >
      {open ? (
        <BotSidebarSearchPanel
          entries={panel.entries}
          allEntries={panel.allEntries}
          bots={panel.bots}
          onSelect={select}
          onSupersede={supersede}
          menuActions={menuActions}
          onHasQueryChange={setHasQuery}
        />
      ) : null}
      {/* Hidden, not unmounted, while results show: rows keep their chats and keep reading purposes. */}
      <div
        className={cn('flex min-h-0 flex-col', fillHeight && 'flex-1', showingResults && 'hidden')}
        data-bot-sidebar-list-slot=""
        data-bot-sidebar-list-under-results={showingResults ? '' : undefined}
      >
        {children}
      </div>
      {shareDialog}
    </div>
  )
}

function BotSidebarSearchPanel({
  entries,
  allEntries,
  bots,
  onSelect,
  onSupersede,
  menuActions,
  onHasQueryChange
}: Pick<SearchPanelProps, 'entries' | 'allEntries'> & {
  bots: readonly Bot[]
  onSelect: BotSidebarSearchState['select']
  onSupersede: BotSidebarSearchState['supersede']
  menuActions: BotSearchResultMenuActions
  onHasQueryChange: (hasQuery: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [statuses, setStatuses] = useState<ReadonlySet<BotSearchStatus>>(() => new Set())
  const inputRef = useRef<HTMLInputElement>(null)
  const requestedPurposes = useRef(false)
  const hidePaused = useAppStoreKey(
    'botSidebarView',
    (botSidebarView) => botSidebarView.hidePausedBots
  )
  const otherFilters = useAppStoreFields(
    ['botSidebarView', 'botsVisibleHostIds'],
    (s) =>
      s.botsVisibleHostIds !== null ||
      s.botSidebarView.hideSleepingBots ||
      s.botSidebarView.hideFailedBots ||
      s.botSidebarView.hidePoppedOutBots ||
      s.botSidebarView.hideSharedBots
  )
  const readRowPurpose = useBotPurposeReader()
  const hasQuery = query.trim() !== ''
  const searching = hasQuery || statuses.size > 0
  const accepts = useBotSearchStatusFilter(allEntries, statuses)
  const rosterPurposes = useKnownBotPurposes()
  const search = useMemo(
    () =>
      createBotSidebarSearchIndex({
        shown: entries,
        all: hidePaused ? allEntries : entries,
        purposeOf: (entry) => getBotPurpose(entry.id)
      }),
    [entries, allEntries, hidePaused]
  )
  const memberNames = useMemo(
    () =>
      new Map(
        allEntries.flatMap((entry) =>
          entry.kind === 'group'
            ? [
                [
                  entry.group,
                  botGroupMemberBots(entry.group, bots)
                    .map((bot) => bot.name)
                    .join(', ')
                ] as const
              ]
            : []
        )
      ),
    [allEntries, bots]
  )
  const readPurpose = useCallback(
    (entry: BotSearchEntry) =>
      entry.kind === 'bot'
        ? (readRowPurpose(entry.id) ?? rosterPurposes.get(botRefKey(entry.bot)) ?? null)
        : (memberNames.get(entry.group) ?? null),
    [readRowPurpose, rosterPurposes, memberNames]
  )
  const result = useMemo(
    () => search(query, readPurpose, accepts),
    [search, query, readPurpose, accepts]
  )
  // Before the first paint, so the open field never shows at a height typing would then change.
  useLayoutEffect(() => {
    const input = inputRef.current
    return input ? holdSidebarBotsHeightForSearch(input) : undefined
  }, [])
  useBotSearchViewport(inputRef, searching)
  // A result that stops matching while focused would drop focus, and with it the arrows and Esc.
  const focusedResult = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (focusedResult.current && !focusedResult.current.isConnected) {
      focusedResult.current = null
      inputRef.current?.focus()
    }
  }, [result])
  // Before paint: the host hides the list and fills the box in the same frame as the first keystroke,
  // so a no-match line never shows at the top and then moves to the middle.
  useLayoutEffect(() => {
    onHasQueryChange(searching)
  }, [searching, onHasQueryChange])
  useEffect(() => () => onHasQueryChange(false), [onHasQueryChange])

  const requestPurposes = (): void => {
    if (!requestedPurposes.current) {
      requestedPurposes.current = true
      void refreshBotPurposes()
    }
  }
  const changeQuery = (value: string): void => {
    if (value.trim()) {
      requestPurposes()
    }
    setQuery(value)
    onSupersede()
  }
  const changeStatuses = (next: ReadonlySet<BotSearchStatus>): void => {
    if (next.size > 0) {
      requestPurposes()
    }
    setStatuses(next)
    onSupersede()
  }
  const clear = (): void => {
    changeQuery('')
    inputRef.current?.focus()
  }
  const label = t('bots.search.label', 'Search bots')
  const first = result.matches[0]
  // Nothing to list: the no-match line fills the held box under the field, centered in it.
  const empty = searching && result.matches.length === 0
  const paused = result.hiddenPausedMatches > 0
  return (
    <div
      // The split holds the section's height: a field-only panel must not shrink, or the field spills onto the list.
      // With results it is the only thing shown and shrinks so they scroll under the field; fewer leave the rest empty.
      // Only an empty result grows to fill: a growing panel as the list comes back would clamp its kept scroll.
      className={cn(
        'group/bot-search flex flex-col',
        searching ? 'min-h-0' : 'shrink-0',
        empty && 'grow'
      )}
      data-bot-sidebar-search={entries.length <= 1 ? 'single-row' : 'multiple-rows'}
    >
      {/* Insets match the list's and a row's, so the field's glyph sits over the bots' pictures.
          The gap below separates the field from the first row. */}
      <div className="relative shrink-0 px-2 pt-1 pb-1.5">
        <Search className="pointer-events-none absolute top-1/2 left-[22px] size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          autoFocus
          type="search"
          value={query}
          aria-label={label}
          placeholder={label}
          density="compact"
          focusFeedback="border"
          inset="leadingIcon"
          adornment={hasQuery ? 'filterAndClear' : 'trailing'}
          className="[&::-webkit-search-cancel-button]:hidden"
          onChange={(event) => changeQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'ArrowDown' &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              const firstResult = event.currentTarget
                .closest('[data-bot-sidebar-search]')
                ?.querySelector<HTMLButtonElement>('[data-bot-search-result]')
              if (firstResult) {
                event.preventDefault()
                firstResult.focus()
              }
              return
            }
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) {
              return
            }
            event.preventDefault()
            if (first) {
              onSelect(first.entry)
            }
          }}
        />
        {hasQuery ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="absolute top-1/2 right-8.5 size-6 -translate-y-1/2"
            aria-label={t('bots.search.clear', 'Clear search')}
            // Keeps focus in the field: clearing unmounts this button.
            onMouseDown={(event) => event.preventDefault()}
            onClick={clear}
          >
            <X className="size-3" />
          </Button>
        ) : null}
        <BotSearchStatusMenu picked={statuses} onChange={changeStatuses} focusRef={inputRef} />
      </div>
      {searching ? (
        <div
          className={cn(
            'bot-sidebar-scrollbar flex min-h-0 flex-col overflow-y-auto overscroll-y-contain pb-1 px-1',
            // Results start at the top as a list; a no-match line sits in the middle of the held box.
            empty && 'grow justify-center-safe'
          )}
          onFocus={({ target }) => {
            focusedResult.current = target.hasAttribute('data-bot-search-result') ? target : null
          }}
          onBlur={() => {
            focusedResult.current = null
          }}
        >
          {result.matches.map((match) => (
            <BotSearchResultRow
              key={match.entry.id}
              match={match}
              enterTarget={match === first && result.matches.length > 1}
              // A name match still shows what the bot is for, as its row does.
              purposeLine={match.purpose ? null : readPurpose(match.entry)}
              bots={bots}
              onSelect={onSelect}
              menuActions={menuActions}
            />
          ))}
          {empty || paused ? (
            <BotSidebarFilterHint
              focusRef={inputRef}
              search={{
                empty,
                pausedMatches: result.hiddenPausedMatches,
                hasOtherFilters: otherFilters && entries.length < allEntries.length,
                clearSearch: clear,
                clearStatuses: statuses.size > 0 ? () => changeStatuses(new Set()) : undefined
              }}
            />
          ) : null}
        </div>
      ) : null}
      <BotSearchAnnouncement
        active={searching}
        count={result.matches.length}
        pausedCount={result.hiddenPausedMatches}
      />
    </div>
  )
}

function BotSearchAnnouncement({
  active,
  count,
  pausedCount
}: {
  active: boolean
  count: number
  pausedCount: number
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  useEffect(() => {
    if (!active) {
      setText('')
      return
    }
    const message =
      count === 0 && pausedCount > 0
        ? ''
        : count === 0
          ? t('bots.search.noMatches', 'No matches')
          : t('bots.search.matchCount', '{{count}} matches', {
              count,
              defaultValue_one: '{{count}} match'
            })
    const paused =
      pausedCount > 0
        ? t('bots.search.pausedMatches', '{{count}} paused matches', {
            count: pausedCount,
            defaultValue_one: '{{count}} paused match'
          })
        : null
    // One message when both are spoken, so a language can order and join them its own way.
    const announcement =
      message && paused
        ? t('bots.search.announcement', '{{matches}}. {{paused}}', { matches: message, paused })
        : message || paused || ''
    const timer = window.setTimeout(() => setText(announcement), ANNOUNCE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [active, count, pausedCount, t])
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {text}
    </div>
  )
}
