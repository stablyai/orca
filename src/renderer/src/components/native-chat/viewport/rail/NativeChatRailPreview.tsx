import { useState } from 'react'
import { Presence } from 'radix-ui/internal'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getNativeChatMessageTimeFormatter } from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-time'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'
import { NativeChatRailSearch, type RailSearch } from './NativeChatRailSearch'
import { nativeChatRailRowDisplay, type NativeChatRailResult } from './native-chat-rail-filter'

const NEIGHBORS = 2
const ROW = 6
const HALF_FOCUS = 13
const INSET = 2
const SEARCH_HEIGHT = 10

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
  const above = Math.max(0, Math.min(index, NEIGHBORS))
  const below = Math.min(items.length - index - 1, NEIGHBORS)
  const center = INSET + above * ROW + HALF_FOCUS
  const reelHeight = items.length ? center + HALF_FOCUS + below * ROW + INSET : 16
  const height = reelHeight + (search ? SEARCH_HEIGHT : 0)
  // Anchor the expanded row to the tick, clipping the outer previews first in short panes.
  const top = search
    ? `max(0px, calc(50% - var(--spacing) * ${INSET + NEIGHBORS * ROW + HALF_FOCUS + SEARCH_HEIGHT / 2}))`
    : `clamp(0px, calc(50% + ${offset}px - var(--spacing) * ${center}), max(0px, 100% - var(--spacing) * ${height}))`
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
        style={{ top, height: `min(100%, var(--spacing) * ${height})` }}
        onPointerDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) {
            event.preventDefault()
          }
        }}
      >
        <div className={cn(MENU_SURFACE_CLASS, 'flex h-full flex-col overflow-hidden p-0')}>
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
                className="absolute inset-x-1.5 motion-safe:transition-[top] motion-safe:duration-200 motion-safe:ease-out"
                style={{
                  top: `clamp(min(50%, var(--spacing) * ${HALF_FOCUS}), var(--spacing) * ${center}, max(50%, 100% - var(--spacing) * ${HALF_FOCUS}))`
                }}
              >
                <PreviewReel
                  key={search?.query.trim() ?? ''}
                  panelId={search?.panelId}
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

type Slide = { item: NativeChatRailItem; index: number; reply: string; position: number }
const REEL_MOTION = 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out'
const TRAIL_SIZE = 8

// Retarget one moving strip. Restarting an entrance animation per prompt blanks fast scrolls.
function PreviewReel({
  items,
  index,
  panelId,
  reply,
  matches,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  panelId?: string
  reply: string
  matches: readonly NativeChatRailResult[] | null
  onPick: (item: NativeChatRailItem) => void
}): React.JSX.Element {
  const item = items[index]!
  const t = useTranslate()
  const locale = useIntlLocale()
  const [slides, setSlides] = useState<Slide[]>(() => [{ item, index, reply, position: 0 }])
  const current = slides.at(-1)!
  if (current.item.id !== item.id) {
    const position = current.position + Math.sign(index - current.index)
    // Keep enough trailing frames to cover a fling, replacing the destination on reversal.
    const trail = slides.slice(-TRAIL_SIZE).filter((slide) => slide.position !== position)
    setSlides([...trail, { item, index, reply, position }])
  }
  const label = (row: NativeChatRailItem, rowIndex: number): React.ReactNode => {
    const text = nativeChatRailItemLabel(row, t)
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
  const position = current.position
  const transform = `translateY(${-position * 100}%)`
  const positions = slides.map((slide) => slide.position)
  const start = Math.max(0, index + Math.min(...positions) - position - NEIGHBORS)
  const end = index + Math.max(...positions) - position + NEIGHBORS + 1
  const neighbors = items.slice(start, end)
  return (
    <>
      {[-NEIGHBORS, 1].map((offset) => (
        <div
          key={offset}
          className={cn(
            'absolute inset-x-0 h-12 overflow-hidden',
            offset < 0
              ? 'bottom-13 [mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_80%,transparent_100%)]'
              : 'top-13 [mask-image:linear-gradient(to_top,transparent,var(--foreground)_80%,transparent_100%)]'
          )}
        >
          <div className={cn('relative h-6', REEL_MOTION)} style={{ transform }}>
            {neighbors.map((row, i) => {
              const distance = start + i - index - offset
              return (
                <button
                  type="button"
                  key={row.id}
                  role={panelId ? 'option' : undefined}
                  aria-selected={panelId ? false : undefined}
                  aria-setsize={panelId ? items.length : undefined}
                  aria-posinset={panelId ? start + i + 1 : undefined}
                  tabIndex={-1}
                  aria-hidden={distance < 0 || distance >= NEIGHBORS}
                  onClick={() => onPick(row)}
                  className="absolute inset-x-0 h-6 cursor-pointer truncate rounded-md px-3 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  style={{ top: `${(position + distance) * 100}%` }}
                >
                  {label(row, start + i)}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <button
        type="button"
        tabIndex={-1}
        role={panelId ? 'option' : undefined}
        id={panelId ? `${panelId}-option-${index}` : undefined}
        aria-selected={panelId ? true : undefined}
        aria-setsize={panelId ? items.length : undefined}
        aria-posinset={panelId ? index + 1 : undefined}
        onClick={() => onPick(item)}
        className="absolute inset-x-0 h-26 -translate-y-1/2 cursor-pointer overflow-hidden rounded-md bg-accent/60 text-left text-foreground hover:bg-accent [mask-image:linear-gradient(to_bottom,transparent,var(--foreground)_10%,var(--foreground)_90%,transparent)]"
      >
        <span className={cn('absolute inset-0', REEL_MOTION)} style={{ transform }}>
          {slides.map((slide) => {
            const active = slide === current
            const message = active ? item : slide.item
            const excerpt = active ? reply : slide.reply
            const date = message.timestamp === null ? null : new Date(message.timestamp)
            const time =
              date && Number.isFinite(date.getTime())
                ? getNativeChatMessageTimeFormatter(locale).formatDated(date)
                : null
            return (
              <span
                key={slide.position}
                aria-hidden={!active}
                style={{ top: `${slide.position * 100}%` }}
                className="absolute inset-x-0 flex h-full flex-col justify-center gap-1 px-3"
              >
                {time && (
                  <span className="truncate text-2xs text-muted-foreground tabular-nums">
                    {time}
                  </span>
                )}
                <span className="line-clamp-2 text-sm leading-snug font-medium">
                  {label(message, active ? index : slide.index)}
                </span>
                {excerpt && (
                  <span className="truncate text-xs text-muted-foreground">{excerpt}</span>
                )}
              </span>
            )
          })}
        </span>
      </button>
    </>
  )
}
