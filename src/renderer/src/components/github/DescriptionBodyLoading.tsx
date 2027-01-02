import { cn } from '@/lib/class-names'

/** Each row is one line of the loaded description's text. */
export function DescriptionBodyLoading(): React.JSX.Element {
  return (
    // Why: a fast read never flashes bars; reduced motion skips the fade and shows them at once.
    <div
      aria-hidden="true"
      className="animate-in fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none"
    >
      {['w-4/5', 'w-3/5', 'w-2/5'].map((width) => (
        <div key={width} className="flex h-[1lh] items-center">
          <span
            className={cn(
              'block h-2.5 shrink-0 rounded bg-muted-foreground/20 dark:bg-muted-foreground/15',
              width
            )}
          />
        </div>
      ))}
    </div>
  )
}
