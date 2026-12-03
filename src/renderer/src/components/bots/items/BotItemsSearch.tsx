// The Home tab's item search: a toggle beside the Items filter, the field under the header, and the
// items it found, which stand in for the grouped list while the field has words.
import { useLayoutEffect, useMemo, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'
import {
  BOT_ITEM_LIMITS,
  botItemActivityAt,
  formatBotItemNumber,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import {
  botItemSearchSnippetMark,
  botItemSearchTitleRanges
} from '../../../../../shared/bots/bot-item-search-snippet'
import { BotPanelSectionHeader } from '../BotPanelSection'
import { BotSearchMarked } from '../BotSearchResultRow'
import { BotItemNumberColumn } from './BotItemNumberColumn'
import { BotItemStatusIcon } from './BotItemStatusIcon'
import { useBotItemStatusName } from './bot-item-status-name'
import type { BotItemSearchHit, BotItemsSearch } from './use-bot-items-search'

const HIT = '[data-bot-item-search-hit]'
const FIELD = '[data-bot-items-search-field] input'
const NOTE = 'flex flex-wrap items-center gap-x-1 px-2 py-1 text-xs text-muted-foreground'

/** Keys an IME owns (CJK, say), a candidate's Enter included, belong to it, not to the search. */
function composing(event: React.KeyboardEvent): boolean {
  return isImeOwnedKeyboardEvent(event) || event.key === 'Process'
}

/** Esc anywhere in the field or the results, their buttons too, closes the search. */
function closeOnEscape(onClose: () => void): (event: React.KeyboardEvent) => void {
  return (event) => {
    if (event.key !== 'Escape' || composing(event)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }
}

function panelOf(node: Element): Element | null {
  return node.closest('[data-bot-home-panel]')
}

export function BotItemsSearchButton({
  open,
  onToggle,
  buttonRef
}: {
  open: boolean
  onToggle: () => void
  buttonRef: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.items.search.open', 'Search items')
  return (
    // No tooltip while open, so it never covers the field. A narrow header keeps its room for the bot's name.
    <Tooltip open={open ? false : undefined}>
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-expanded={open}
          className="@max-[284px]:hidden"
          onClick={onToggle}
        >
          <Search />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function BotItemsSearchField({
  query,
  ready,
  onQuery,
  onClose
}: {
  query: string
  /** The results answer the words as typed now, so Enter may open the first. */
  ready: boolean
  onQuery: (query: string) => void
  /** Esc: the tab closes the search and puts focus back on its toggle. */
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const label = t('bots.items.search.label', 'Search items and comments')
  // No autoFocus: opening the search focuses the field, so a remount (a host reconnecting) takes no focus.
  return (
    <div
      className="relative px-0.5"
      data-bot-items-search-field=""
      onKeyDown={closeOnEscape(onClose)}
    >
      <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={input}
        type="search"
        value={query}
        maxLength={BOT_ITEM_LIMITS.searchQuery}
        aria-label={label}
        placeholder={label}
        density="compact"
        inset="leadingIcon"
        adornment={query ? 'trailing' : 'none'}
        className="[&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (composing(event)) {
            return
          }
          const first = panelOf(event.currentTarget)?.querySelector<HTMLButtonElement>(HIT)
          if (event.key === 'ArrowDown' && first) {
            event.preventDefault()
            first.focus()
          } else if (event.key === 'Enter' && first && ready) {
            event.preventDefault()
            first.click()
          }
        }}
      />
      {query ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="absolute top-1/2 right-1.5 size-6 -translate-y-1/2"
          aria-label={t('bots.items.search.clear', 'Clear search')}
          // Keeps focus in the field: clearing unmounts this button.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onQuery('')
            input.current?.focus()
          }}
        >
          <X className="size-3" />
        </Button>
      ) : null}
    </div>
  )
}

export function BotItemsSearchResults({
  search,
  now,
  focusUid,
  query,
  onReturned,
  onOpen,
  onClear,
  onClose
}: {
  search: BotItemsSearch
  now: number
  /** The hit Back returns to: focused as the results mount. */
  focusUid: string | null
  query: string
  /** The hit Back returned to took focus: a later mount (a host reconnecting) leaves focus alone. */
  onReturned: () => void
  onOpen: (item: BotItem) => void
  onClear: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { hits, more, pending, failed, retry } = search
  const list = useRef<HTMLDivElement>(null)
  // Only as the results mount: Back is the one way here with a hit to return to.
  const returnTo = useRef(focusUid)
  useLayoutEffect(() => {
    // Taken once: later runs (a new onReturned each render) find nothing.
    const uid = returnTo.current
    returnTo.current = null
    if (uid) {
      list.current
        ?.querySelector<HTMLButtonElement>(`[data-bot-item-search-hit="${CSS.escape(uid)}"]`)
        ?.focus()
      onReturned()
    }
  }, [onReturned])
  // Every hit's number column fits the widest number, as the grouped list's rows do.
  const numberColumn = useMemo(
    (): React.CSSProperties & { '--bot-item-number-chars': number } => ({
      '--bot-item-number-chars': hits.reduce(
        (widest, hit) => Math.max(widest, formatBotItemNumber(hit.item.number).length),
        0
      )
    }),
    [hits]
  )
  const settled = !pending && !failed
  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (composing(event)) {
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const target = event.target
    if (step === 0 || !(target instanceof HTMLButtonElement)) {
      return
    }
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(HIT)]
    const next = rows[rows.indexOf(target) + step]
    // Up from the first hit goes back to the field.
    const field = step < 0 ? panelOf(event.currentTarget)?.querySelector<HTMLElement>(FIELD) : null
    const to = next ?? field
    if (to) {
      event.preventDefault()
      to.focus()
    }
  }
  return (
    <section className="flex flex-col gap-0.5" onKeyDown={closeOnEscape(onClose)}>
      <BotPanelSectionHeader
        title={t('bots.items.search.results', 'Results')}
        summary={hits.length > 0 ? `${hits.length}${more ? '+' : ''}` : null}
        live={pending ? <LoadingSpinner className="size-3.5" /> : null}
      />
      {hits.length > 0 ? (
        <div ref={list} role="list" style={numberColumn} onKeyDown={moveFocus}>
          {hits.map((hit) => (
            <BotItemSearchRow
              key={hit.item.uid}
              hit={hit}
              query={query}
              now={now}
              onOpen={onOpen}
            />
          ))}
        </div>
      ) : null}
      {failed ? (
        <p className={NOTE}>
          {t('bots.items.search.failed', "Couldn't search this bot's items.")}
          <Button variant="link" size="inlineText" onClick={retry}>
            {t('bots.items.search.retry', 'Try again')}
          </Button>
        </p>
      ) : settled && hits.length === 0 ? (
        <p className={NOTE}>
          {t('bots.items.search.noMatch', 'No items match.')}
          <span aria-hidden="true">·</span>
          <Button
            variant="link"
            size="inlineText"
            onClick={(event) => {
              // This note goes with the words; the field keeps focus.
              panelOf(event.currentTarget)?.querySelector<HTMLElement>(FIELD)?.focus()
              onClear()
            }}
          >
            {t('bots.items.search.clear', 'Clear search')}
          </Button>
        </p>
      ) : null}
      {more ? (
        <p className={NOTE}>
          {t('bots.items.search.more', 'Showing the best {{shown}}. Add words to narrow it down.', {
            shown: hits.length
          })}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {settled
          ? t('bots.items.search.matchCount', '{{count}} items match', {
              count: hits.length,
              defaultValue_one: '{{count}} item matches'
            })
          : ''}
      </p>
    </section>
  )
}

/** A found item: its status, number, title and age, and under them the comment words that matched. */
function BotItemSearchRow({
  hit,
  query,
  now,
  onOpen
}: {
  hit: BotItemSearchHit
  query: string
  now: number
  onOpen: (item: BotItem) => void
}): React.JSX.Element {
  const statusName = useBotItemStatusName()
  const { item, snippet } = hit
  const closed = item.status === 'done' || item.status === 'canceled'
  const marked = snippet ? botItemSearchSnippetMark(snippet, query) : null
  return (
    <div role="listitem">
      <button
        type="button"
        data-bot-item-search-hit={item.uid}
        title={item.title}
        className="flex w-full min-w-0 items-start gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={() => onOpen(item)}
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          <BotItemStatusIcon status={item.status} />
        </span>
        <BotItemNumberColumn number={item.number} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-[13px] leading-5',
                closed ? 'text-muted-foreground' : 'text-foreground'
              )}
            >
              <BotSearchMarked
                text={item.title}
                ranges={botItemSearchTitleRanges(item.title, query)}
              />
            </span>
            <span className="sr-only">{statusName(item.status)}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground @max-[284px]:hidden">
              {formatShortTimeAgo(botItemActivityAt(item, now), now)}
            </span>
          </span>
          {marked ? (
            <span className="line-clamp-2 text-xs leading-4 break-words text-muted-foreground">
              <BotSearchMarked text={marked.text} ranges={marked.ranges} />
            </span>
          ) : null}
        </span>
      </button>
    </div>
  )
}
