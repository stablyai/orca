import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/class-names'
import { NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS } from './appearance/native-chat-appearance-style'

import type { NativeChatThoughtTimes } from '#shared/native-chat/tools/native-chat-live-step'
import {
  NativeChatLiveStepScope,
  type NativeChatLiveStep
} from './conversation/turns/NativeChatLiveClock'

/** Every transcript draws its rows here: composer-wide, and the region Find in chat searches. */
export function NativeChatTranscriptColumn({
  ref,
  className,
  botFindUnfolded,
  liveStep,
  thoughtTimes,
  children
}: {
  ref?: Ref<HTMLDivElement>
  className?: string
  botFindUnfolded?: boolean
  liveStep?: NativeChatLiveStep
  thoughtTimes?: NativeChatThoughtTimes
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      ref={ref}
      data-native-chat-transcript-column
      data-native-chat-bot-find-unfolded={botFindUnfolded}
      // Shares the composer's maximum width; rail clearance and the 5px inner inset narrow constrained panes.
      className={cn(NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS, className)}
    >
      {liveStep ? (
        <NativeChatLiveStepScope step={liveStep} thoughtTimes={thoughtTimes}>
          {children}
        </NativeChatLiveStepScope>
      ) : (
        children
      )}
    </div>
  )
}
