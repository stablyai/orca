import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { parseBotSearchQuery } from '../../../../shared/bots/bot-sidebar-search'
import {
  indexBotPicks,
  matchBotPicks,
  type BotPickCandidate,
  type BotPickMatch
} from './bot-pick-matches'

const SEARCH_FROM = 7

type SearchState = {
  scope: string
  shown: boolean
  query: string
  activeKey: string | null
  announceCount: boolean
  announcement: string
  announcementId: number
}

function initialSearch(scope: string, shown: boolean): SearchState {
  return {
    scope,
    shown,
    query: '',
    activeKey: null,
    announceCount: false,
    announcement: '',
    announcementId: 0
  }
}

export function useBotPickSearch<T>({
  candidates,
  scope = '',
  enabled = true,
  multiple = false,
  groupKey,
  isPicked,
  isDisabled,
  onPick,
  onSubmit
}: {
  candidates: readonly BotPickCandidate<T>[]
  scope?: string
  enabled?: boolean
  multiple?: boolean
  /** Sections shown while idle, keeping keyboard order aligned. A query ranks across all of them. */
  groupKey?: (item: T) => string
  isPicked: (item: T) => boolean
  isDisabled?: (item: T) => boolean
  onPick: (item: T) => void
  onSubmit?: (active: T | undefined) => void
}) {
  const t = useTranslate()
  const listId = useId()
  const inputId = `${listId}-search`
  const input = useRef<HTMLInputElement>(null)
  const eligible = enabled && candidates.length >= SEARCH_FROM
  const [stored, setSearch] = useState(() => initialSearch(scope, eligible))
  let state = stored
  if (stored.scope !== scope || (!enabled && stored.shown)) {
    state = initialSearch(scope, eligible)
    setSearch(state)
  } else if (eligible && !stored.shown) {
    state = { ...stored, shown: true }
    setSearch(state)
  }

  const searching = enabled && state.shown
  const query = useMemo(() => parseBotSearchQuery(state.query), [state.query])
  const rows = useMemo<BotPickMatch<T>[]>(
    () => candidates.map((row, index) => ({ ...row, optionId: `${listId}-option-${index}` })),
    [candidates, listId]
  )
  const indexed = useMemo(() => (searching ? indexBotPicks(rows) : []), [rows, searching])
  const results = useMemo(() => {
    const matched = query ? matchBotPicks(indexed, query) : rows
    return groupKey && !query
      ? [...Map.groupBy(matched, (row) => groupKey(row.item)).values()].flat()
      : matched
  }, [groupKey, indexed, query, rows])
  const navigable = results.filter((row) => !isDisabled?.(row.item))
  const explicitActive = state.activeKey
    ? navigable.find((row) => row.key === state.activeKey)
    : undefined
  const active = explicitActive ?? (query ? navigable[0] : undefined)
  if (state.activeKey !== null && !explicitActive) {
    setSearch({ ...state, activeKey: null })
  }

  const resultCount = t('bots.picker.count', '{{count}} bots', {
    count: results.length,
    defaultValue_one: '{{count}} bot'
  })

  function activate(row: BotPickMatch<T>): void {
    if (isDisabled?.(row.item)) {
      return
    }
    const options = { name: row.name }
    const announcement = multiple
      ? isPicked(row.item)
        ? t('bots.picker.removed', '{{name}} removed', options)
        : t('bots.picker.added', '{{name}} added', options)
      : t('bots.picker.selected', '{{name}} selected', options)
    setSearch((previous) => ({
      ...previous,
      activeKey: row.key,
      announcement,
      announcementId: previous.announcementId + 1
    }))
    onPick(row.item)
  }

  function focusInput(): void {
    input.current?.focus({ preventScroll: true })
  }

  function clear(): void {
    setSearch((previous) => ({
      ...previous,
      query: '',
      activeKey: null,
      announceCount: parseBotSearchQuery(previous.query) !== null
    }))
    focusInput()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (isScreenSubmitShortcut(event)) {
      if (onSubmit) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) {
          onSubmit(active?.item)
        }
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (
        active &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        activate(active)
      }
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const offset = event.key === 'ArrowDown' ? 1 : -1
      const at = active ? navigable.indexOf(active) + offset : offset > 0 ? 0 : navigable.length - 1
      const next = navigable[Math.max(0, Math.min(at, navigable.length - 1))]
      if (next) {
        setSearch((previous) => ({ ...previous, activeKey: next.key }))
      }
    }
  }

  return {
    searching,
    filtering: query !== null,
    query: state.query,
    results,
    resultCount,
    announceCount: state.announceCount,
    announcement: state.announcement,
    announcementId: state.announcementId,
    clear,
    focusInput,
    listId,
    multiple,
    input,
    activeId: active?.optionId,
    focusFromRow(key: string) {
      if (navigable.some((row) => row.key === key)) {
        setSearch((previous) => ({ ...previous, activeKey: key }))
      }
      focusInput()
    },
    inputProps: {
      ref: input,
      id: inputId,
      role: 'combobox',
      'aria-controls': listId,
      'aria-expanded': true,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': active?.optionId,
      value: state.query,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const value = event.currentTarget.value
        setSearch((previous) => ({
          ...previous,
          query: value,
          activeKey: null,
          announceCount:
            parseBotSearchQuery(previous.query) !== null || parseBotSearchQuery(value) !== null
        }))
      },
      onKeyDown: handleKeyDown
    },
    onEscapeKeyDown(event: globalThis.KeyboardEvent) {
      if (
        state.query &&
        event.target instanceof HTMLElement &&
        (event.target.id === inputId || event.target.dataset.botPickClear === inputId)
      ) {
        event.preventDefault()
        clear()
      }
    },
    optionProps(row: BotPickMatch<T>) {
      const disabled = isDisabled?.(row.item) ?? false
      return {
        id: row.optionId,
        role: 'option',
        tabIndex: -1,
        disabled,
        'aria-selected': isPicked(row.item),
        'aria-disabled': disabled || undefined,
        onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => {
          if (event.button === 0) {
            event.preventDefault()
          }
        },
        onClick: () => activate(row)
      }
    }
  }
}

export type BotPickSearch<T> = ReturnType<typeof useBotPickSearch<T>>
