import type { MouseEvent, ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** A long host and path loses its middle, so the last path segment stays readable. */
export function BotItemLinkMiddleTruncated({ text }: { text: string }): React.JSX.Element {
  const cut = text.lastIndexOf('/') + 1
  return (
    <span className="flex min-w-0 flex-1">
      <span className="min-w-0 truncate">{text.slice(0, cut)}</span>
      <span className="max-w-[60%] shrink-0 truncate">{text.slice(cut)}</span>
    </span>
  )
}

/** One line per link: its icon, name and a muted label, then a fixed slot every row keeps (CI, or Stop
 *  while a worker runs), so all labels end on one edge. What a second line would say is on hover. */
export function BotItemLinkLine({
  icon,
  name,
  label,
  slot,
  disabled,
  onClick,
  wrap
}: {
  icon: ReactNode
  name: ReactNode
  label?: ReactNode
  slot?: ReactNode
  disabled?: boolean
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
  /** Wraps the row's button: its tooltip or hover card. */
  wrap?: (button: React.JSX.Element) => React.JSX.Element
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-[13px] text-foreground outline-none enabled:cursor-pointer disabled:text-muted-foreground"
    >
      <span className="flex w-5 shrink-0 items-center justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1">{name}</span>
      {label ? (
        <span className="flex shrink-0 items-center text-xs tabular-nums text-muted-foreground">
          {label}
        </span>
      ) : null}
    </button>
  )
  return (
    <div
      className={cn(
        'group/link -mx-1.5 flex h-6 min-w-0 items-center gap-2 rounded-md px-1.5 has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring/50',
        !disabled && 'hover:bg-accent'
      )}
    >
      {/* A wrapper the hover card adds still takes the row's width, so labels keep one right edge. */}
      <div className="flex h-full min-w-0 flex-1 *:flex *:h-full *:min-w-0 *:flex-1">
        {wrap ? wrap(button) : button}
      </div>
      <span className="-ml-1 flex h-[18px] w-4 shrink-0 items-center justify-center">{slot}</span>
    </div>
  )
}

export function BotItemLinkName({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return (
    <span className={cn('min-w-0 truncate', muted && 'text-muted-foreground')}>{children}</span>
  )
}

export function botItemLinkTip(
  tip: string | undefined
): ((button: React.JSX.Element) => React.JSX.Element) | undefined {
  if (!tip) {
    return undefined
  }
  return function TipRow(button) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="max-w-80 break-words">
          {tip}
        </TooltipContent>
      </Tooltip>
    )
  }
}
