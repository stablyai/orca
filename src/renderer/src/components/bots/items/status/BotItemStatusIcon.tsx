// An item's status glyph: Planned a dashed ring, In progress a still yellow ring with its right half
// filled (still, so a list of open items does not spin; the worker chip keeps the spinner), Waiting a
// grey ring with its lower half filled, Needs you an orange dot (grey once stale), Done a check,
// Canceled a slashed circle.
import { CircleCheck, CircleSlash } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { BotItemStatus } from '../../../../../../shared/bots/items/bot-items'

// Every default glyph shares one 10 px box and 2 px stroke; the header picker menu uses 12 px and a
// unified 1.5 px stroke (3 SVG units in viewBox 24, via inline style so it beats [&_svg]:stroke-[1.5]).
const BOX = 'size-2.5 shrink-0'
const MENU_BOX = 'size-3 shrink-0'
const RING = `${BOX} rounded-full border-2`
const LUCIDE = { size: 10, strokeWidth: 2, absoluteStrokeWidth: true } as const
const MENU_STROKE = { strokeWidth: 3 } as const
const MENU_LUCIDE = { size: 12, strokeWidth: 3, style: MENU_STROKE } as const

export function BotItemStatusIcon({
  status,
  stale = false,
  size = 'default',
  className
}: {
  status: BotItemStatus
  stale?: boolean
  size?: 'default' | 'menu'
  className?: string
}): React.JSX.Element {
  const menu = size === 'menu'
  const box = menu ? MENU_BOX : BOX
  switch (status) {
    case 'needs_you':
      if (menu) {
        return (
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            stroke="none"
            className={cn(
              MENU_BOX,
              stale ? 'text-muted-foreground/60' : 'text-agent-question',
              className
            )}
          >
            <circle cx="12" cy="12" r="10.2" fill="currentColor" />
          </svg>
        )
      }
      return (
        <span
          aria-hidden
          className={cn(
            BOX,
            'rounded-full',
            stale ? 'bg-muted-foreground/60' : 'bg-agent-question',
            className
          )}
        />
      )
    case 'working':
      return (
        // Waiting's ring, yellow, with its right half filled.
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={menu ? 3 : 4.8}
          style={menu ? MENU_STROKE : undefined}
          className={cn(box, 'overflow-visible text-agent-working', className)}
        >
          <circle cx="12" cy="12" r="10" />
          <path d="M12 4.4a7.6 7.6 0 0 1 0 15.2z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'waiting':
      return (
        // Lucide's ring at the same stroke weight as Done and Canceled.
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={menu ? 3 : 4.8}
          style={menu ? MENU_STROKE : undefined}
          className={cn(box, 'overflow-visible text-muted-foreground', className)}
        >
          <circle cx="12" cy="12" r="10" />
          <path d="M4.4 12a7.6 7.6 0 0 0 15.2 0z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'planned':
      if (menu) {
        return (
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={3}
            strokeLinecap="round"
            style={MENU_STROKE}
            className={cn(MENU_BOX, 'overflow-visible text-muted-foreground', className)}
          >
            <circle cx="12" cy="12" r="10" strokeDasharray="5.4 5.07" />
          </svg>
        )
      }
      return (
        <span
          aria-hidden
          className={cn(RING, 'border-dashed border-muted-foreground', className)}
        />
      )
    case 'done':
      return (
        <CircleCheck
          aria-hidden
          {...(menu ? MENU_LUCIDE : LUCIDE)}
          className={cn(box, 'text-status-success', className)}
        />
      )
    case 'canceled':
      return (
        <CircleSlash
          aria-hidden
          {...(menu ? MENU_LUCIDE : LUCIDE)}
          className={cn(box, 'text-muted-foreground', className)}
        />
      )
  }
}
