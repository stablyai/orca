// Search controls and state for the bot Items panel: header toggle, search bar below the
// header, and Cmd+F / Ctrl+F when focused inside the panel.
import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { tryHandlePanelFindShortcut } from '@/components/right-sidebar/file-explorer/selection/file-explorer-search-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from '#shared/bots/bot-item-groups'
import {
  filterBotLiveWorkingRowsByQuery,
  type BotLiveWorkingRow
} from '#shared/bots/items/bot-item-live-working'
import type { BotItem } from '#shared/bots/items/bot-items'
import { createBotItemsSearchIndex } from '#shared/bots/items/bot-items-search'
import { botLiveWorkingTitle } from './BotLiveWorkingRowView'
import { isPlainSearchKey } from './bot-item-search-keys'
import { stepAcrossSearchGroups } from './bot-item-row-tab-stops'

const SEARCH_INPUT_ATTR = 'data-bot-items-search-input'
const NO_LIVE_WORKING: readonly BotLiveWorkingRow[] = []

type BotItemsSearchFirstMatch =
  | { kind: 'item'; item: BotItem }
  | { kind: 'live'; row: BotLiveWorkingRow }

function firstBotItemsSearchMatch(
  result: ReturnType<ReturnType<typeof createBotItemsSearchIndex>>,
  liveResult: ReturnType<typeof filterBotLiveWorkingRowsByQuery>
): BotItemsSearchFirstMatch | null {
  if (!result && !liveResult) {
    return null
  }
  for (const id of BOT_ITEM_GROUP_IDS) {
    if (id === 'working') {
      const liveRow = liveResult?.rows[0]
      if (liveRow) {
        return { kind: 'live', row: liveRow }
      }
    }
    const item = result?.groups[id][0]
    if (item) {
      return { kind: 'item', item }
    }
  }
  return null
}

export type BotItemsSearch = ReturnType<typeof useBotItemsSearch>

export function useBotItemsSearch({
  groups,
  liveWorking = NO_LIVE_WORKING,
  panelRef,
  enabled,
  onOpen,
  onOpenLiveWorking
}: {
  groups: BotItemGroups
  liveWorking?: readonly BotLiveWorkingRow[]
  panelRef: React.RefObject<HTMLDivElement | null>
  enabled: boolean
  onOpen?: (item: BotItem) => void
  onOpenLiveWorking?: (row: BotLiveWorkingRow) => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)

  const runSearch = useMemo(() => (open ? createBotItemsSearchIndex(groups) : null), [open, groups])
  const result = useMemo(() => (runSearch ? runSearch(query) : null), [runSearch, query])
  const liveResult = useMemo(
    () =>
      open
        ? filterBotLiveWorkingRowsByQuery(liveWorking, query, (row) => botLiveWorkingTitle(row, t))
        : null,
    [open, liveWorking, query, t]
  )
  const searching = open && (result !== null || liveResult !== null)
  const firstMatch = useMemo(
    () => firstBotItemsSearchMatch(result, liveResult),
    [result, liveResult]
  )

  const openSearch = (): void => {
    setOpen(true)
    if (inputRef.current && !inputRef.current.closest('[inert]')) {
      inputRef.current.focus({ preventScroll: true })
      inputRef.current.select()
    } else {
      requestAnimationFrame(() => {
        // Auto-focus can already have accepted typing before this frame.
        inputRef.current?.focus({ preventScroll: true })
      })
    }
  }

  /** Clears the query; closes and focuses the toggle unless `keepOpen` keeps the input focused. */
  const dismiss = (keepOpen = false): void => {
    setQuery('')
    if (keepOpen) {
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    setOpen(false)
    buttonRef.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      const { keybindings, activeModal } = useAppStore.getState()
      if (activeModal !== 'none') {
        return
      }
      tryHandlePanelFindShortcut({
        event,
        platform,
        keybindings,
        inputAttr: SEARCH_INPUT_ATTR,
        matchFocus: (el) => Boolean(panelRef.current?.contains(el)),
        onOpen: openSearch
      })
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, panelRef])

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (
      !open ||
      event.defaultPrevented ||
      event.key !== 'Escape' ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    const target = event.target
    if (
      !(target instanceof Element) ||
      !event.currentTarget.contains(target) ||
      (isEditableTarget(target) && !target.hasAttribute(SEARCH_INPUT_ATTR))
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (!searching || !isPlainSearchKey(event)) {
      return
    }
    if (event.key === 'ArrowDown' && stepAcrossSearchGroups(panelRef.current, null, 1)) {
      event.preventDefault()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (firstMatch?.kind === 'item') {
        onOpen?.(firstMatch.item)
      } else if (firstMatch?.kind === 'live') {
        onOpenLiveWorking?.(firstMatch.row)
      }
    }
  }

  return {
    open,
    query,
    searching,
    result,
    liveResult,
    firstMatch,
    inputRef,
    buttonRef,
    openSearch,
    setQuery,
    dismiss,
    onInputKeyDown,
    onPanelKeyDown
  }
}

export function BotItemsSearchButton({
  search: { open, buttonRef, openSearch, dismiss }
}: {
  search: BotItemsSearch
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.items.search.label', 'Search items')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          variant="ghost-muted-disclosure"
          size="icon-xs"
          aria-label={label}
          aria-expanded={open}
          data-bot-items-search-toggle=""
          onClick={() => (open ? dismiss() : openSearch())}
        >
          <Search className="size-3.5" />
        </Button>
      </TooltipTrigger>
      {!open ? (
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

export function BotItemsSearchBar({
  search: { query, inputRef, setQuery, dismiss, onInputKeyDown }
}: {
  search: BotItemsSearch
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.items.search.label', 'Search items')
  return (
    <div className="px-2">
      <div className="relative min-w-0">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          autoFocus
          type="search"
          variant="sidebarSearch"
          density="compact"
          focusFeedback="border"
          inset="leadingIcon"
          adornment={query ? 'trailing' : 'none'}
          data-bot-items-search-input=""
          className="[&::-webkit-search-cancel-button]:hidden"
          value={query}
          aria-label={label}
          placeholder={t('bots.items.search.placeholder', 'Search items…')}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
        />
        {query ? (
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            aria-label={t('bots.search.clear', 'Clear search')}
            data-bot-items-search-clear=""
            className="absolute top-1/2 right-0.5 size-6 -translate-y-1/2"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => dismiss(true)}
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}
