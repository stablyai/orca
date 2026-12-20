import { useState } from 'react'
import { Presence } from 'radix-ui/internal'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getNativeChatMessageTimeFormatter } from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-time'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { nativeChatRailItemLabel } from './native-chat-rail-item-label'

const NEIGHBORS = 2
const ROW = 6
const HALF_FOCUS = 13
const INSET = 2

export function NativeChatRailPreview({
  items,
  index,
  offset,
  reply,
  open,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  offset: number
  reply: string
  open: boolean
  onPick: (item: NativeChatRailItem) => void
}): React.JSX.Element {
  const above = Math.min(index, NEIGHBORS)
  const below = Math.min(items.length - index - 1, NEIGHBORS)
  const center = INSET + above * ROW + HALF_FOCUS
  const height = center + HALF_FOCUS + below * ROW + INSET
  // Anchor the expanded row to the tick, clipping the outer previews first in short panes.
  const top = `clamp(0px, calc(50% + ${offset}px - var(--spacing) * ${center}), max(0px, 100% - var(--spacing) * ${height}))`
  return (
    <Presence.Presence present={open}>
      <div
        data-native-chat-rail-preview
        inert={!open}
        className={cn(
          'absolute right-8.5 z-20 w-84 max-w-[calc(100%-var(--spacing)*12)] pr-2.5 [@container(height<320px)]:pr-8.5 duration-200 motion-safe:transition-[top,height] motion-safe:ease-out motion-reduce:animate-none',
          open
            ? 'pointer-events-auto animate-in fade-in-0 motion-safe:slide-in-from-right-1'
            : 'pointer-events-none animate-out fade-out-0 motion-safe:slide-out-to-right-1'
        )}
        style={{ top, height: `min(100%, var(--spacing) * ${height})` }}
        onPointerDown={(event) => event.preventDefault()}
      >
        <div className={cn(MENU_SURFACE_CLASS, 'relative h-full overflow-hidden p-0')}>
          <div
            className="absolute inset-x-1.5 motion-safe:transition-[top] motion-safe:duration-200 motion-safe:ease-out"
            style={{
              top: `clamp(min(50%, var(--spacing) * ${HALF_FOCUS}), var(--spacing) * ${center}, max(50%, 100% - var(--spacing) * ${HALF_FOCUS}))`
            }}
          >
            <PreviewReel items={items} index={index} reply={reply} onPick={onPick} />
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
  reply,
  onPick
}: {
  items: readonly NativeChatRailItem[]
  index: number
  reply: string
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
                  tabIndex={-1}
                  aria-hidden={distance < 0 || distance >= NEIGHBORS}
                  onClick={() => onPick(row)}
                  className="absolute inset-x-0 h-6 cursor-pointer truncate rounded-md px-3 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  style={{ top: `${(position + distance) * 100}%` }}
                >
                  {nativeChatRailItemLabel(row, t)}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <button
        type="button"
        tabIndex={-1}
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
                  {nativeChatRailItemLabel(message, t)}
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
