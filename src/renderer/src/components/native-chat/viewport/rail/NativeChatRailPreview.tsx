import { useState, type Ref } from 'react'
import { Presence } from 'radix-ui/internal'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  formatUiNarrowDuration,
  formatUiNarrowRelativeTime,
  getUiRelativeTimeFormatter
} from '@/i18n/relative-time-format'
import { useElementSize } from '@/hooks/use-element-size'
import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { shallow } from '@/store/shallow'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { nativeChatRailPrompt, nativeChatRailSwitchLabel } from './native-chat-rail-item-label'
import { NativeChatRailSearch, type RailSearch } from './NativeChatRailSearch'
import { nativeChatRailRowDisplay, type NativeChatRailResult } from './native-chat-rail-filter'

const NEIGHBORS = 3
const ROW = 6
const MAX_HALF_FOCUS = 12.5
const INSET = 2
const SEARCH_HEIGHT = 10
const SEARCH_NEIGHBORS = 12
const SEARCH_ROW = 7

function searchRows(count: number): number {
  return Math.min(Math.max(0, count - 1), SEARCH_NEIGHBORS)
}

function searchTop(total: number): string {
  const height = SEARCH_HEIGHT + 2 * (INSET + MAX_HALF_FOCUS) + searchRows(total) * SEARCH_ROW
  return `max(0px, calc(50% - var(--spacing) * ${height / 2}))`
}

export function railSearchCenter(total: number, count: number): string {
  const center = SEARCH_HEIGHT + INSET + MAX_HALF_FOCUS + (searchRows(count) * SEARCH_ROW) / 2
  return `min(50%, calc(${searchTop(total)} + var(--spacing) * ${center}))`
}

type BoxExtent = { textHeight: number; above: number; below: number }

export function NativeChatRailPreview({
  items,
  index,
  offset,
  reply,
  open,
  search,
  matches,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  offset: number
  reply: string
  open: boolean
  search: RailSearch | null
  matches: readonly NativeChatRailResult[] | null
  onPick: (item: NativeChatRailItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  // At either end of a search, use the spare space for results on the other side.
  const rowHeight = search ? SEARCH_ROW : ROW
  const available = Math.max(0, items.length - 1)
  const before = Math.max(0, index)
  const after = available - before
  const count = searchRows(items.length)
  const above = search
    ? Math.min(before, Math.max(SEARCH_NEIGHBORS / 2, count - after))
    : Math.min(before, NEIGHBORS)
  const below = search ? count - above : Math.min(after, NEIGHBORS)
  const { ref: measure, size } = useElementSize<HTMLSpanElement>()
  // Measure the text independently of the animated frame so wrapping never feeds back into its height.
  const halfOf = (height: number): string =>
    height ? `${height / 2}px` : `calc(var(--spacing) * ${MAX_HALF_FOCUS})`
  const textHeight = size?.height ?? 0
  const half = halfOf(textHeight)
  // Shrinking under a wheeling pointer would hand the wheel to the transcript behind.
  const [held, setHeld] = useState<BoxExtent | null>(null)
  if (held && !open) {
    setHeld(null)
  }
  const box: BoxExtent = {
    textHeight: Math.max(textHeight, held?.textHeight ?? 0),
    above: search ? above : Math.max(above, held?.above ?? 0),
    below: search ? below : Math.max(below, held?.below ?? 0)
  }
  const extent = (rows: number): string =>
    `calc(${halfOf(box.textHeight)} + var(--spacing) * ${INSET + rows * rowHeight})`
  const center = extent(box.above)
  const tail = extent(box.below)
  const height = `calc(${center} + ${tail} + var(--spacing) * ${search ? SEARCH_HEIGHT : 0})`
  // Keep the input still while filtering and clip the outer rows first in short panes.
  const top = search
    ? searchTop(search.positions.size)
    : `clamp(0px, calc(50% + ${offset}px - ${center}), max(0px, 100% - ${height}))`
  const anchor = search ? `clamp(100% - ${tail}, 50%, ${center})` : center
  return (
    <Presence.Presence present={open}>
      <div
        data-native-chat-rail-preview
        id={search?.panelId}
        role={search ? 'dialog' : undefined}
        aria-label={search ? t('components.native-chat.railLabel', 'Your messages') : undefined}
        data-native-chat-rail-panel={search ? true : undefined}
        data-native-chat-typing-redirect-ignore="true"
        inert={!open}
        className={cn(
          'absolute right-8.5 z-20 w-100 max-w-[calc(100%-var(--spacing)*12)] pr-2.5 [@container(height<320px)]:pr-8.5 duration-200 motion-safe:transition-[top,height] motion-safe:ease-out motion-reduce:animate-none',
          open
            ? 'pointer-events-auto animate-in fade-in-0 motion-safe:slide-in-from-right-1'
            : 'pointer-events-none animate-out fade-out-0 motion-safe:slide-out-to-right-1'
        )}
        style={{ top, height: `min(100%, ${height})` }}
        onWheel={() => setHeld((current) => (shallow(current, box) ? current : box))}
        onPointerLeave={() => setHeld(null)}
        onPointerDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) {
            event.preventDefault()
          }
        }}
      >
        <div
          className={cn(
            MENU_SURFACE_CLASS,
            'flex h-full flex-col overflow-hidden p-0',
            !search && 'border-0'
          )}
        >
          {search && (
            <NativeChatRailSearch
              search={search}
              count={items.length}
              index={index}
              onEnter={() => {
                const item = items[index]
                if (item) {
                  onPick(item)
                }
              }}
            />
          )}
          <div
            className="relative min-h-0 flex-1 overflow-hidden"
            id={search ? `${search.panelId}-list` : undefined}
            role={search ? 'listbox' : undefined}
            aria-label={search ? t('components.native-chat.railLabel', 'Your messages') : undefined}
          >
            {items.length ? (
              <div
                className="absolute inset-x-1.5 -translate-y-1/2 motion-safe:transition-[top,height] motion-safe:duration-200 motion-safe:ease-out"
                style={{
                  top: `clamp(min(50%, ${half}), ${anchor}, max(50%, 100% - ${half}))`,
                  height: `calc(2 * ${half})`
                }}
              >
                <PreviewReel
                  key={search?.query.trim() ?? ''}
                  search={search}
                  measure={measure}
                  above={above}
                  below={below}
                  matches={matches}
                  items={items}
                  index={index}
                  reply={reply}
                  onPick={onPick}
                />
              </div>
            ) : (
              <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
                {t('components.native-chat.railNoMatches', 'No messages match')}
              </p>
            )}
          </div>
        </div>
      </div>
    </Presence.Presence>
  )
}

function PromptAge({ date }: { date: Date }): React.JSX.Element {
  const locale = useIntlLocale()
  const now = useNow(30_000)
  return <time dateTime={date.toISOString()}>{promptAge(date.getTime(), now, locale)}</time>
}

function promptAge(timestamp: number, now: number, locale: string): string {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  const parts = [
    [days, 'day'],
    [hours, 'hour'],
    [minutes % 60, 'minute']
  ] as const
  const [first, second] = parts.filter(([value]) => value > 0)
  if (!first) {
    return getUiRelativeTimeFormatter(locale).format(0, 'second')
  }
  // Other locales may place the relative word before the duration.
  if (second && /^en(-|$)/i.test(locale)) {
    return `${formatUiNarrowDuration(first[0], first[1], locale)} ${formatUiNarrowRelativeTime(-second[0], second[1], locale)}`
  }
  return formatUiNarrowRelativeTime(-first[0], first[1], locale)
}

type Slide = { item: NativeChatRailItem; index: number; reply: string; position: number }
const REEL_MOTION = 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out'
const TRAIL_SIZE = 8

// Retarget one moving strip. Restarting an entrance animation per prompt blanks fast scrolls.
function PreviewReel({
  items,
  index,
  search,
  measure,
  above,
  below,
  reply,
  matches,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  search: RailSearch | null
  measure: Ref<HTMLSpanElement>
  above: number
  below: number
  reply: string
  matches: readonly NativeChatRailResult[] | null
  onPick: (item: NativeChatRailItem) => void
}): React.JSX.Element {
  const panelId = search?.panelId
  const item = items[index]!
  const date = item.timestamp == null ? null : new Date(item.timestamp)
  const t = useTranslate()
  const [hovered, setHovered] = useState(false)
  const [slides, setSlides] = useState<Slide[]>(() => [{ item, index, reply, position: 0 }])
  const current = slides.at(-1)!
  if (current.item.id !== item.id) {
    const position = current.position + Math.sign(index - current.index)
    // Keep enough trailing frames to cover a fling, replacing the destination on reversal.
    const trail = slides.slice(-TRAIL_SIZE).filter((slide) => slide.position !== position)
    setSlides([...trail, { item, index, reply, position }])
  }
  const prompt = (row: NativeChatRailItem, rowIndex: number): React.ReactNode => {
    const text = nativeChatRailPrompt(row, t)
    const result = matches?.[rowIndex]
    if (!result?.match || result.item.id !== row.id) {
      return text
    }
    const display = nativeChatRailRowDisplay(text, result.match, rowIndex === index ? 42 : 24)
    const mark = display.mark
    if (!mark) {
      return text
    }
    return (
      <>
        {display.text.slice(0, mark.start)}
        <mark className="bg-transparent p-0 font-semibold text-theme-accent">
          {display.text.slice(mark.start, mark.end)}
        </mark>
        {display.text.slice(mark.end)}
      </>
    )
  }
  const label = (row: NativeChatRailItem, rowIndex: number): React.ReactNode => {
    const change = nativeChatRailSwitchLabel(row, t)
    if (!change) {
      return prompt(row, rowIndex)
    }
    return (
      <>
        <span className="sr-only">{change.label} </span>
        <span
          aria-hidden
          dir="ltr"
          className={cn(
            'mr-1.5 inline-block truncate align-bottom text-xs font-medium text-theme-accent',
            rowIndex === index ? 'max-w-full' : 'max-w-1/2'
          )}
        >
          {change.text}
        </span>
        {prompt(row, rowIndex)}
      </>
    )
  }
  const position = current.position
  const transform = `translateY(${-position * 100}%)`
  const positions = slides.map((slide) => slide.position)
  const start = Math.max(0, index + Math.min(...positions) - position - above)
  const end = index + Math.max(...positions) - position + below + 1
  const neighbors = items.slice(start, end)
  return (
    <>
      {[-1, 1].map((direction) => {
        const upper = direction < 0
        const rows = upper ? above : below
        const fade = upper ? index > above : items.length - index - 1 > below
        return (
          <div
            key={direction}
            className={cn(
              'absolute inset-x-0 overflow-hidden',
              upper ? 'bottom-full' : 'top-full',
              search
                ? fade &&
                    (upper
                      ? '[mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_3rem)]'
                      : '[mask-image:linear-gradient(to_top,transparent,var(--foreground)_3rem)]')
                : upper
                  ? '[mask-image:linear-gradient(to_bottom,transparent_-32%,var(--foreground)_80%,transparent_100%)]'
                  : '[mask-image:linear-gradient(to_top,transparent_-32%,var(--foreground)_80%,transparent_100%)]'
            )}
            style={{ height: `calc(var(--spacing) * ${rows * (search ? SEARCH_ROW : ROW)})` }}
          >
            <div
              className={cn(
                'absolute inset-x-0',
                upper ? 'bottom-0' : 'top-0',
                search ? 'h-7' : 'h-6',
                REEL_MOTION
              )}
              style={{ transform }}
            >
              {neighbors.map((row, i) => {
                const distance = start + i - index
                const visible = upper
                  ? distance < 0 && distance >= -above
                  : distance > 0 && distance <= below
                return (
                  <button
                    type="button"
                    key={row.id}
                    role={panelId ? 'option' : undefined}
                    aria-selected={panelId ? false : undefined}
                    aria-setsize={panelId ? items.length : undefined}
                    aria-posinset={panelId ? start + i + 1 : undefined}
                    tabIndex={-1}
                    aria-hidden={!visible}
                    onClick={() => onPick(row)}
                    className="absolute inset-x-0 flex h-full cursor-pointer items-center rounded-md px-3 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    style={{ top: `${(position + distance - direction) * 100}%` }}
                  >
                    <span className="truncate">{label(row, start + i)}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
      {/* Focus stays in the search input, so keys can't open this by focusing the row. */}
      <Tooltip
        delayDuration={450}
        open={hovered || search?.keyboard === true}
        onOpenChange={setHovered}
      >
        <TooltipTrigger asChild>
          <button
            type="button"
            tabIndex={-1}
            role={panelId ? 'option' : undefined}
            id={panelId ? `${panelId}-option-${index}` : undefined}
            aria-selected={panelId ? true : undefined}
            aria-setsize={panelId ? items.length : undefined}
            aria-posinset={panelId ? index + 1 : undefined}
            onClick={() => onPick(item)}
            className="absolute inset-0 size-full cursor-pointer overflow-hidden rounded-md bg-accent/60 text-left text-foreground hover:bg-accent [mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_10%,var(--foreground)_90%,transparent)]"
          >
            <span className={cn('absolute inset-0', REEL_MOTION)} style={{ transform }}>
              {slides.map((slide) => {
                const active = slide === current
                const message = active ? item : slide.item
                const excerpt = active ? reply : slide.reply
                const original = search?.positions.get(message.id)
                return (
                  <span
                    key={slide.position}
                    aria-hidden={!active}
                    style={{ top: `${slide.position * 100}%` }}
                    className="absolute inset-x-0 flex h-full items-center overflow-hidden"
                  >
                    <span
                      ref={active ? measure : undefined}
                      className="flex w-full min-w-0 flex-col gap-1 p-3"
                    >
                      <span className="line-clamp-2 text-sm leading-snug font-medium">
                        {label(message, active ? index : slide.index)}
                      </span>
                      {(excerpt || search) && (
                        <span className="flex items-end gap-2 text-xs text-muted-foreground">
                          <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">
                            {excerpt}
                          </span>
                          {search && original != null && (
                            <span dir="ltr" className="shrink-0 text-2xs tabular-nums">
                              {original + 1}/{search.positions.size}
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </span>
                )
              })}
            </span>
          </button>
        </TooltipTrigger>
        {date && Number.isFinite(date.getTime()) && (
          <TooltipContent
            side="left"
            sideOffset={12}
            className="max-w-[var(--radix-tooltip-content-available-width)]"
          >
            <PromptAge date={date} />
          </TooltipContent>
        )}
      </Tooltip>
    </>
  )
}
