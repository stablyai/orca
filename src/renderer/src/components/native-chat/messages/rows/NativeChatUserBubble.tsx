// The person's own message bubble, for their prompts and anything else they said in the chat.
import { cn } from '@/lib/class-names'
import { modThemeLook } from '../../mod-panes/theme/mod-theme-rules'

export function NativeChatUserBubble({
  className,
  messageId,
  children
}: {
  className?: string
  /** Which of a mod theme's looks it takes, where the theme has several. */
  messageId?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-native-chat-look="user"
      data-native-chat-look-turn={modThemeLook(messageId ?? '')}
      data-native-chat-user-bubble
      className={cn(
        'min-w-0 max-w-[80%] rounded-xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2.5 text-sm text-chat-foreground-strong',
        className
      )}
    >
      {children}
    </div>
  )
}
