import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/class-names'
import { NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS } from './appearance/native-chat-appearance-style'

/** Every transcript draws its rows here: composer-wide, and the region Find in chat searches. */
export function NativeChatTranscriptColumn({
  ref,
  className,
  botFindUnfolded,
  botGroupRailClearance,
  children
}: {
  ref?: Ref<HTMLDivElement>
  className?: string
  botFindUnfolded?: boolean
  /** A desktop bot group chat's column keeps room on the right for the message rail. */
  botGroupRailClearance?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={ref}
      data-native-chat-transcript-column
      data-native-chat-bot-find-unfolded={botFindUnfolded}
      data-bot-group-rail-clearance={botGroupRailClearance ? '' : undefined}
      // Shares the composer's maximum width; rail clearance and the 5px inner inset narrow constrained panes.
      className={cn(NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS, className)}
    >
      {children}
    </div>
  )
}
