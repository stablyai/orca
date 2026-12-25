import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { cn } from '@/lib/class-names'
import { useDictationPillPlace, type DictationPillAnchor } from './dictation-pill-anchor'

/** The pill's floating container: over the anchor pane, or at the window's bottom centre without one. */
export function DictationPillShell({
  anchor,
  inline = false,
  testId,
  className,
  children
}: {
  anchor: DictationPillAnchor | null
  /** Lays the pill out in flow instead of floating it, e.g. inside a feature tip's demo. */
  inline?: boolean
  testId: string
  className?: string
  children: React.ReactNode
}) {
  const { box, overPopover } = useDictationPillPlace(inline ? null : anchor)
  return (
    <div
      data-testid={testId}
      data-dictation-pill=""
      className={cn(
        'flex h-10 items-center gap-2 rounded-full px-2 text-[13px]',
        'border border-border bg-popover/95 text-popover-foreground shadow-floating backdrop-blur',
        'transition-[opacity,translate] duration-180 ease-out starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-opacity',
        !inline && 'fixed z-50 -translate-x-1/2',
        // Over the popover it dictates into (z-[60]), under menus (z-[70]).
        overPopover && 'z-[65]',
        !inline && !box && 'bottom-12 left-1/2 w-[min(440px,calc(100vw-2rem))]',
        className
      )}
      style={!inline && box ? { left: box.left, bottom: box.bottom, width: box.width } : undefined}
      // Presses on the pill keep focus where the words are going.
      {...keepFocusPressProps}
    >
      {children}
    </div>
  )
}
