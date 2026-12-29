import { cn } from '@/lib/class-names'

/** A row inside the composer tray stack (thread goal, MCP tray). */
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
    <div
      data-native-chat-composer-tab-strip=""
      data-composer-tray-row=""
      className={cn(
        'text-xs text-muted-foreground transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
        layout === 'row' ? 'flex items-start gap-2 py-1 pr-1 pl-3' : 'flex flex-col'
      )}
      {...dataAttributes}
    >
      {children}
    </div>
  )
}
