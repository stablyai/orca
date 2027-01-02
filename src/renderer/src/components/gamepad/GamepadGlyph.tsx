import { Plus } from 'lucide-react'
import { cn } from '@/lib/class-names'

export type GamepadGlyphName =
  | 'A'
  | 'B'
  | 'X'
  | 'Y'
  | 'LB'
  | 'RB'
  | 'LT'
  | 'RT'
  | 'L'
  | 'R'
  | 'D-pad'

/** A controller button drawn in the shape it has under the thumb. */
export function GamepadGlyph({
  name,
  primary = false
}: {
  name: GamepadGlyphName
  /** The one button that moves things forward. */
  primary?: boolean
}): React.JSX.Element {
  const isStick = name === 'L' || name === 'R'
  return (
    <span
      className={cn(
        'inline-flex h-5 min-w-5 shrink-0 items-center justify-center border border-muted-foreground/50 text-xs leading-none font-medium',
        name.length > 1 ? 'rounded-sm px-1' : 'rounded-full',
        isStick && 'mx-0.5 outline outline-offset-1 outline-muted-foreground/50',
        name === 'D-pad' && 'px-0',
        primary
          ? 'border-primary bg-primary text-primary-foreground'
          : 'bg-popover text-popover-foreground'
      )}
    >
      {name === 'D-pad' ? <Plus className="size-4" strokeWidth={5} aria-label={name} /> : name}
    </span>
  )
}
