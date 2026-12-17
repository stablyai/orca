// The person's own message bubble, for their prompts and anything else they said in the chat.
import { cn } from '@/lib/class-names'

export function NativeChatUserBubble({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        // Aim for 16em on narrow rows, keeping a leading gutter and the usual 80% on wide rows.
        'min-w-0 max-w-[clamp(80%,16em,100%_-_var(--spacing)*2)] rounded-xl border border-chat-user-border bg-chat-user-surface px-(--bubble-inset) py-2.5 text-sm text-chat-foreground-strong',
        '[--bubble-inset:--spacing(3.5)] @max-[18rem]/native-chat-scroll:[--bubble-inset:--spacing(1.5)]',
        className
      )}
    >
      {children}
    </div>
  )
}
