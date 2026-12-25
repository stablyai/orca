import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatToolCallBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

/** Muted text with a band of full-strength text sweeping across it; still under reduced motion. */
export const NATIVE_CHAT_LIVE_SHIMMER =
  'text-muted-foreground shimmer shimmer-color-foreground shimmer-angle-0 shimmer-spread-9 shimmer-duration-2200 shimmer-steps-30 motion-reduce:animate-none'

/** The live turn's newest step: the call running now, or none while it is quiet. */
export type NativeChatLiveStep = {
  call: NativeChatToolCallBlock | undefined
  /** This client's time for the step's start; null when nothing proves it. */
  startedAt: number | null
}

export const NativeChatLiveStepContext = createContext<NativeChatLiveStep>({
  call: undefined,
  startedAt: null
})

export const NativeChatTextsAppearingContext = createContext(0)
const CountTextContext = createContext<React.Dispatch<React.SetStateAction<number>> | null>(null)

/** Holds the live line back while a text of the transcript is still appearing on screen. */
export function useNativeChatTextAppearing(appearing: boolean): void {
  const count = useContext(CountTextContext)
  useLayoutEffect(() => {
    if (!appearing) {
      return
    }
    count?.((texts) => texts + 1)
    return () => count?.((texts) => texts - 1)
  }, [appearing, count])
}

export function NativeChatLiveStepScope(props: { step: NativeChatLiveStep; children: ReactNode }) {
  const [textsAppearing, setTextsAppearing] = useState(0)
  return (
    <NativeChatLiveStepContext value={props.step}>
      <CountTextContext value={setTextsAppearing}>
        <NativeChatTextsAppearingContext value={textsAppearing}>
          {props.children}
        </NativeChatTextsAppearingContext>
      </CountTextContext>
    </NativeChatLiveStepContext>
  )
}

/** How long the running call has run. Only this leaf re-renders each second; it is blank until one has passed. */
export function NativeChatLiveClock(): React.JSX.Element | null {
  const t = useTranslate()
  const { startedAt } = useContext(NativeChatLiveStepContext)
  const seconds = useNativeChatElapsedSeconds(startedAt, startedAt !== null)
  return seconds < 1 ? null : (
    <span aria-hidden className="-ms-0.5 shrink-0 text-sm tabular-nums text-chat-foreground-faint">
      {formatNativeChatDuration(seconds, t)}
    </span>
  )
}

/** "Thinking", then "Thinking for 1s": counts from when the turn went quiet, where that is known. */
export function NativeChatThinkingLabel(): ReactNode {
  const t = useTranslate()
  const { startedAt } = useContext(NativeChatLiveStepContext)
  const seconds = useNativeChatElapsedSeconds(startedAt, startedAt !== null)
  return seconds < 1
    ? t('components.native-chat.status.thinking', 'Thinking')
    : t('components.native-chat.status.thinkingFor', 'Thinking for {{duration}}', {
        duration: formatNativeChatDuration(seconds, t)
      })
}
