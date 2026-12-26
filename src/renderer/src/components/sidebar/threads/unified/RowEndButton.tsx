import type { MouseEvent, ReactNode, SyntheticEvent } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/class-names'

const stop = (event: SyntheticEvent) => event.stopPropagation()

/** A compact row's one button; it takes the place of the row's time while the row is hovered. */
export function RowEndButton({
  label,
  icon: Icon,
  onPress,
  time
}: {
  label: string
  icon: LucideIcon
  onPress: () => void
  time?: ReactNode
}): React.JSX.Element {
  return (
    <span className="group/archive relative grid shrink-0 items-center justify-items-end leading-none">
      {time ? (
        <span className="pointer-events-none flex items-center [grid-area:1/1] transition-opacity duration-150 group-hover/compact-agent-row:opacity-0 group-has-focus-visible/archive:opacity-0 [@media(hover:none)]:opacity-0">
          {time}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={(event: MouseEvent) => {
          event.stopPropagation()
          // The next row moves under the pointer, and a double click must not take it too.
          if (event.detail <= 1) {
            onPress()
          }
        }}
        onMouseDown={stop}
        onPointerDown={stop}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.stopPropagation()
          }
        }}
        className={cn(
          '[grid-area:1/1] -me-[3px] inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground/70 hover:text-foreground',
          'can-hover:opacity-0 transition-opacity duration-150',
          'group-hover/compact-agent-row:opacity-100 focus-visible:opacity-100'
        )}
      >
        <Icon className="size-3.5" />
      </button>
    </span>
  )
}
