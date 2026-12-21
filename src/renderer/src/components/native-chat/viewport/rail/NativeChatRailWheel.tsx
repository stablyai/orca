import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { railWheelDepth, railWheelY } from './native-chat-rail-wheel'

export function NativeChatRailWheel({
  ticks,
  expanded,
  selected,
  pendingId,
  travel,
  marksRef
}: {
  ticks: readonly (NativeChatRailItem | undefined)[]
  expanded: boolean
  selected: string | null
  pendingId: string | null
  travel: number
  marksRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const count = ticks.length
  if (!count) {
    return (
      <div
        aria-hidden
        className="flex h-7 flex-col items-center justify-between py-0.5 motion-safe:animate-in motion-safe:fade-in-0"
        onPointerDown={(event) => event.preventDefault()}
      >
        <span className="h-[2px] w-2 rounded-full bg-foreground/10" />
        <span className="h-[2px] w-3 rounded-full bg-foreground/20" />
        <span className="h-[2px] w-2 rounded-full bg-foreground/10" />
      </div>
    )
  }
  return (
    <div
      aria-hidden
      ref={marksRef}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {/* Keep a mark just past each edge for the next wheel step. */}
      {Array.from({ length: count + 2 }, (_, i) => {
        const slot = i - 1
        const item = ticks[slot]
        const depth = railWheelDepth(slot, count)
        const pitch = railWheelY(slot + 1, count) - railWheelY(slot, count)
        const center = Math.round(railWheelY(slot, count) + pitch / 2)
        return (
          <span
            key={travel + slot}
            className={cn(
              'absolute inset-x-0 top-0 flex justify-center motion-safe:transition-[transform,opacity] motion-safe:duration-200 motion-safe:ease-out',
              pendingId === item?.id && 'motion-safe:animate-pulse'
            )}
            style={{
              transform: `translateY(calc(${center - 1}px - var(--rail-fraction, 0) * ${pitch}px)) scaleX(${expanded ? depth : 1})`,
              opacity: !item
                ? 0
                : item.id === selected && !expanded
                  ? 0
                  : item.forkedHere
                    ? expanded
                      ? depth
                      : 0.9
                    : expanded
                      ? depth ** 2 * 0.65
                      : 0.18
            }}
          >
            <span
              className={cn(
                'h-[2px] rounded-full motion-safe:transition-[width]',
                item?.forkedHere ? 'bg-theme-accent' : 'bg-foreground',
                expanded ? 'w-4' : 'w-2'
              )}
            />
          </span>
        )
      })}
    </div>
  )
}

export function NativeChatRailControls({
  open,
  index,
  total,
  onSearch
}: {
  open: boolean
  index: number
  total: number
  onSearch: (() => void) | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.railFilterPlaceholder', 'Filter your messages')
  return (
    <div
      inert={!open}
      className={cn(
        'pointer-events-none absolute inset-0 z-30 text-center text-2xs text-muted-foreground tabular-nums transition-opacity duration-200 starting:opacity-0 motion-reduce:transition-none',
        open ? 'opacity-100' : 'opacity-0'
      )}
    >
      <div className="pointer-events-auto absolute inset-x-0 bottom-full flex flex-col items-center gap-1 pb-1">
        {onSearch && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                tabIndex={-1}
                aria-label={label}
                data-native-chat-rail-search
                className="[@container(height<320px)]:absolute [@container(height<320px)]:right-full [@container(height<320px)]:bottom-0"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onSearch}
              >
                <Search className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        )}
        <span aria-hidden>{Math.max(0, index)}</span>
      </div>
      <span aria-hidden className="absolute inset-x-0 top-full pt-1">
        {total - index - 1}
      </span>
    </div>
  )
}
