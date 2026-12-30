import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { needsYouLabel } from './needs-you-label'

/** How many wait on the owner, in the time's place of a Bots sidebar row. A number alone, so it fits
 *  every width and language; a bot's hover card and a folder's tooltip say what it counts. */
export function BotNeedsYouBadge({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    // Past the text's edge, so the filled badge sits as near its side as the picture does. Its tint
    // deepens inside a needs-you button.
    <span className="-mr-1 flex h-4 min-w-5 shrink-0 items-center justify-center rounded-[5px] bg-agent-question/15 px-1.5 text-3xs leading-none font-semibold text-agent-question-text tabular-nums group-hover/needs-you:bg-agent-question/25">
      <span aria-hidden>{count > 999 ? '999+' : count}</span>
      <span className="sr-only">{needsYouLabel(t, count)}</span>
    </span>
  )
}

/** Interactive button around `BotNeedsYouBadge` that stops row click/drag propagation. */
export function BotNeedsYouButton({
  name,
  count,
  onPress,
  onPointerDown,
  onClick,
  className,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children' | 'type' | 'aria-label'> & {
  name: string
  count: number
  onPress: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = needsYouLabel(t, count)
  return (
    <button
      {...props}
      type="button"
      aria-label={`${name} · ${label}`}
      className={cn(
        'group/needs-you -my-0.5 flex h-6 shrink-0 cursor-pointer items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        className
      )}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        event.stopPropagation()
      }}
      onClick={(event) => {
        onClick?.(event)
        event.stopPropagation()
        onPress()
      }}
    >
      <BotNeedsYouBadge count={count} />
    </button>
  )
}
