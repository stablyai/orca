import { NativeChatBotFindUnfoldedContext } from './viewport/find/native-chat-find-query'
import { useUiaBulkTextSuppressed } from '@/hooks/use-uia-bulk-text-suppressed'
import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/class-names'
import { NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS } from './appearance/native-chat-appearance-style'

/** Every transcript draws its rows here: composer-wide, and the region Find in chat searches. */
export function NativeChatTranscriptColumn({
  ref,
  className,
  botFindUnfolded,
  children
}: {
  ref?: Ref<HTMLDivElement>
  className?: string
  botFindUnfolded?: boolean
  children: ReactNode
}): React.JSX.Element {
  const uiaBulkTextSuppressed = useUiaBulkTextSuppressed()
  return (
    <div
      ref={ref}
      data-native-chat-transcript-column
      data-native-chat-bot-find-unfolded={botFindUnfolded}
      // Shares the composer's maximum width; rail clearance and the 5px inner inset narrow constrained panes.
      className={cn(NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS, className)}
      aria-hidden={uiaBulkTextSuppressed || undefined}
    >
      <NativeChatBotFindUnfoldedContext value={botFindUnfolded}>
        {children}
      </NativeChatBotFindUnfoldedContext>
    </div>
  )
}
