import { cn } from '@/lib/class-names'

/** A strip in the rows above the composer (thread goal, temporary worker, MCP tray), on their shared edges. */
export function NativeChatComposerTabStrip({
  children,
  layout = 'row',
  ...dataAttributes
}: {
  children: React.ReactNode
  /** `row` lays out one padded line; `stack` leaves the children to lay out a header and body. */
  layout?: 'row' | 'stack'
} & Record<`data-${string}`, string>): React.JSX.Element {
  return (
    // A dock row like the queue: the same edges, and its own 8px top gap.
    <div
      className="relative shrink-0 px-[max(calc(var(--spacing)*3),var(--native-chat-scrollbar-track-reserve,0px))] pt-2 sm:px-[max(calc(var(--spacing)*4),var(--native-chat-scrollbar-track-reserve,0px))]"
      data-native-chat-composer-tab-strip=""
      {...dataAttributes}
    >
      <div className="pointer-events-auto mx-auto w-full max-w-(--chat-content-max-width)">
        <div
          className={cn(
            'rounded-lg border border-border bg-chat-canvas bg-[linear-gradient(color-mix(in_srgb,var(--muted)_30%,transparent),color-mix(in_srgb,var(--muted)_30%,transparent))] text-xs text-muted-foreground',
            layout === 'row' ? 'flex items-start gap-2 py-1 pr-1 pl-3' : 'flex flex-col'
          )}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
