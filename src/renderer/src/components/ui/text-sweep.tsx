import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { cn } from '@/lib/class-names'

/** One line of muted words with a bright band sweeping over them, moved by the compositor alone. */
export function TextSweep({
  text,
  className
}: {
  text: string
  className?: string
}): React.JSX.Element {
  return (
    <span
      ref={observeOffscreenAnimation}
      className={cn(
        'relative block w-fit max-w-full overflow-hidden text-muted-foreground',
        className
      )}
    >
      <span className="block truncate">{text}</span>
      <span aria-hidden className="text-sweep-band">
        <span className="text-sweep-words" data-text={text} />
      </span>
    </span>
  )
}
