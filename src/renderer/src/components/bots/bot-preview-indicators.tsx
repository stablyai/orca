import React from 'react'
import { ChevronLeft, ChevronRight, CircleDashed } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { handleSpinnerAnimationStart } from '@/components/ui/shared-animation-clock'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'

export function BotPreviewEdge({
  direction,
  count,
  attention,
  signal,
  onPage
}: {
  direction: -1 | 1
  count: number
  attention: number
  signal: BotPreviewSignal
  onPage: (direction: -1 | 1, keyboard: boolean) => void
}) {
  const t = useTranslate()
  if (count === 0) {
    return null
  }
  const action =
    direction === -1
      ? t('bots.section.scrollLeft', 'Scroll left · {{amount}} hidden', { amount: count })
      : t('bots.section.scrollRight', 'Scroll right · {{amount}} hidden', { amount: count })
  const hint = attention
    ? t('bots.connectors.needYou', '{{count}} need you', {
        count: attention,
        defaultValue_one: '{{count}} needs you'
      })
    : signal === 'unread'
      ? t('bots.chats.unread', 'Unread')
      : signal === 'working'
        ? t('sidebar.cardSlot.working', 'Working')
        : null
  const accessibleLabel = hint ? `${action} · ${hint}` : action
  const Chevron = direction === -1 ? ChevronLeft : ChevronRight
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={accessibleLabel}
          className={cn(
            'pointer-events-auto absolute inset-y-0 z-30 grid w-3 cursor-pointer place-items-center from-worktree-sidebar to-transparent text-worktree-sidebar-foreground/85 outline-none hover:text-worktree-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
            direction === -1 ? 'left-0 bg-linear-to-r' : 'right-0 bg-linear-to-l'
          )}
          onClick={(event) => onPage(direction, event.detail === 0)}
        >
          <Chevron aria-hidden className="size-2.5" />
          {signal === 'working' ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-0 -bottom-1 z-10 flex size-3 items-center justify-center rounded-full bg-worktree-sidebar"
            >
              <CircleDashed aria-hidden className="size-2.5 text-agent-working" />
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{accessibleLabel}</TooltipContent>
    </Tooltip>
  )
}

/** Spinning 1.5px yellow circular border matching the folded face attention ring's radius and palette.
 *  Rotates an HTML span on the shared compositor clock inside a non-rotating clip frame so diagonal
 *  rotation corners never expand the horizontal track's scrollable overflow. */
export const BotPreviewWorkingRing = React.memo(
  function BotPreviewWorkingRing(): React.JSX.Element {
    return (
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-0.5 block overflow-clip text-status-warning-text"
      >
        <span
          ref={observeOffscreenAnimation}
          onAnimationStart={handleSpinnerAnimationStart}
          className="agent-working-spinner block size-full"
        >
          <svg viewBox="0 0 24 24" className="block size-full -rotate-90" aria-hidden="true">
            <circle
              cx="12"
              cy="12"
              r="10.75"
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.25}
              strokeWidth={1.5}
              className="motion-reduce:hidden"
            />
            <circle
              cx="12"
              cy="12"
              r="10.75"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray="34 100"
              className="motion-reduce:hidden"
            />
            {/* Dashed static ring under reduced motion so working stays distinct from the solid attention border. */}
            <circle
              cx="12"
              cy="12"
              r="10.75"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray="8 8.6667"
              className="motion-safe:hidden"
            />
          </svg>
        </span>
      </span>
    )
  }
)
