import { ChevronDown, ChevronUp } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/class-names'

/** The item page's one "more" control (Show more, Show all, Show earlier): muted text and a chevron,
 *  foreground and underlined on hover or focus. */
export function BotItemMoreButton({
  up = false,
  className,
  children,
  ...button
}: ComponentProps<'button'> & { up?: boolean }): React.JSX.Element {
  const Chevron = up ? ChevronUp : ChevronDown
  return (
    <button
      type="button"
      className={cn(
        'flex items-center gap-1 rounded-sm text-xs leading-4 text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring/50',
        className
      )}
      {...button}
    >
      <Chevron className="size-3 shrink-0" />
      <span>{children}</span>
    </button>
  )
}
