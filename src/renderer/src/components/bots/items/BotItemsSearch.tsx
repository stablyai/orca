// Search controls and state for the bot Items panel: header toggle, slide-down field below the
// header, Cmd+F / Ctrl+F when focused inside the panel, and a quiet no-matches state.
import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { createBotItemsSearchIndex } from '../../../../../shared/bots/bot-items-search'

const SEARCH_INPUT_ATTR = 'data-bot-items-search-input'

const isOtherEditable = (target: Element): boolean =>
  isEditableTarget(target) && !target.hasAttribute(SEARCH_INPUT_ATTR)

export type BotItemsSearch = ReturnType<typeof useBotItemsSearch>

export function useBotItemsSearch({
  groups,
  panelRef,
  enabled
}: {
  groups: BotItemGroups
  panelRef: React.RefObject<HTMLDivElement | null>
  enabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const focusOnOpen = useRef(false)
  const savedScroll = useRef<{ top: number; active: boolean }>({ top: 0, active: false })

  const runSearch = useMemo(() => (open ? createBotItemsSearchIndex(groups) : null), [open, groups])
  const result = useMemo(() => (runSearch ? runSearch(query) : null), [runSearch, query])
  const searching = open && result !== null

  useLayoutEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  useLayoutEffect(() => {
    if (savedScroll.current.active && !searching && panelRef.current) {
      panelRef.current.scrollTop = savedScroll.current.top
    }
    savedScroll.current.active = searching
  }, [searching, panelRef])

  const openSearch = (): void => {
    if (inputRef.current) {
      inputRef.current.focus({ preventScroll: true })
      inputRef.current.select()
      return
    }
    focusOnOpen.current = true
    setOpen(true)
  }

  const close = (focusToggle = true): void => {
    focusOnOpen.current = false
    setQuery('')
    setOpen(false)
    ;(focusToggle ? buttonRef.current : panelRef.current)?.focus({ preventScroll: true })
  }

  const toggleOpen = (): void => (open ? (setQuery(''), setOpen(false)) : openSearch())

  const changeQuery = (next: string): void => {
    const hasQuery = next.trim() !== ''
    if (!searching && hasQuery) {
      savedScroll.current.top = panelRef.current?.scrollTop ?? 0
    }
    if (panelRef.current && hasQuery && next.trim() !== query.trim()) {
      panelRef.current.scrollTop = 0
    }
    setQuery(next)
  }

  const clearQuery = (): void => {
    setQuery('')
    inputRef.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!enabled) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key === 'Process') {
        return
      }
      const { keybindings, activeModal } = useAppStore.getState()
      if (!keybindingMatchesAction('page.search', event, platform, keybindings)) {
        return
      }
      const panel = panelRef.current
      const active = document.activeElement
      const target =
        active instanceof Element && active !== document.body && active !== document.documentElement
          ? active
          : event.target instanceof Element
            ? event.target
            : null
      if (
        !panel ||
        !target ||
        !panel.contains(target) ||
        activeModal !== 'none' ||
        hasVisibleOverlay({ ignoreDismissed: true }) ||
        isOtherEditable(target)
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) {
        openSearch()
      }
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
      isOtherEditable(target)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }

  return {
    open,
    query,
    searching,
    result,
    inputRef,
    buttonRef,
    toggleOpen,
    changeQuery,
    clearQuery,
    close,
    onPanelKeyDown
  }
}

export function BotItemsSearchButton({ search }: { search: BotItemsSearch }): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.items.search.label', 'Search items')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={search.buttonRef}
          type="button"
          variant="ghost-muted-disclosure"
          size="icon-xs"
          aria-label={label}
          aria-expanded={search.open}
          data-bot-items-search-toggle=""
          onClick={search.toggleOpen}
        >
          <Search className="size-3.5" />
        </Button>
      </TooltipTrigger>
      {!search.open ? (
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}

export function BotItemsSearchBar({ search }: { search: BotItemsSearch }): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.items.search.label', 'Search items')
  return (
    <div className="px-2">
      <div className="relative min-w-0">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={search.inputRef}
          type="search"
          variant="sidebarSearch"
          density="compact"
          focusFeedback="border"
          inset="leadingIcon"
          adornment={search.query ? 'trailing' : 'none'}
          data-bot-items-search-input=""
          className="[&::-webkit-search-cancel-button]:hidden"
          value={search.query}
          aria-label={label}
          placeholder={t('bots.items.search.placeholder', 'Search items…')}
          onChange={(event) => search.changeQuery(event.target.value)}
        />
        {search.query ? (
          <Button
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            aria-label={t('bots.search.clear', 'Clear search')}
            data-bot-items-search-clear=""
            className="absolute top-1/2 right-0.5 size-6 -translate-y-1/2"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => search.close(false)}
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function BotItemsNoMatches({
  query,
  onClear
}: {
  query: string
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-6 py-10 text-center text-xs text-muted-foreground"
    >
      <span className="max-w-full break-words">
        {t('bots.items.search.noMatches', 'No items match “{{query}}”.', { query: query.trim() })}
      </span>
      <Button variant="outline" size="xs" onClick={onClear}>
        {t('bots.search.clear', 'Clear search')}
      </Button>
    </div>
  )
}
