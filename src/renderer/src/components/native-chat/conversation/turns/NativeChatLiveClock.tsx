import { createContext, useContext, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatNativeChatDuration } from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

/** Muted text with a band of full-strength text sweeping across it; still under reduced motion. */
export const NATIVE_CHAT_LIVE_SHIMMER =
  'text-muted-foreground shimmer shimmer-color-foreground shimmer-angle-0 shimmer-spread-9 shimmer-duration-2200 shimmer-steps-30 motion-reduce:animate-none'

/** Client minus host clock, in whole seconds: corrects starts a remote host stamped. */
export const NativeChatHostClockOffsetContext = createContext(0)

/** How long a call has run. Only this leaf re-renders each second; it is blank until one has passed. */
export function NativeChatLiveClock({
  startedAt
}: {
  startedAt: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const seconds = useNativeChatElapsedSeconds(
    startedAt + useContext(NativeChatHostClockOffsetContext),
    true
  )
  return seconds < 1 ? null : (
    <span aria-hidden className="-ms-0.5 shrink-0 text-sm tabular-nums text-chat-foreground-faint">
      {formatNativeChatDuration(seconds, t)}
    </span>
  )
}

/** "Thinking", then "Thinking for 1s": counts from when the turn went quiet, or from the start of the
 *  open thought when that came first (the chat was reopened during it). */
export function NativeChatThinkingLabel({
  reasoningStartedAt
}: {
  reasoningStartedAt: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const offsetMs = useContext(NativeChatHostClockOffsetContext)
  const [quietSince] = useState(() => Date.now())
  const seconds = useNativeChatElapsedSeconds(
    reasoningStartedAt === null ? quietSince : Math.min(quietSince, reasoningStartedAt + offsetMs),
    true
  )
  return (
    <>
      {seconds < 1
        ? t('components.native-chat.status.thinking', 'Thinking')
        : t('components.native-chat.status.thinkingFor', 'Thinking for {{duration}}', {
            duration: formatNativeChatDuration(seconds, t)
          })}
    </>
  )
}
