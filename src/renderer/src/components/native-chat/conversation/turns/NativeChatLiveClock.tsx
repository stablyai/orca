import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { useTranslate } from '@/i18n/use-translate'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { NativeChatToolCallBlock } from '#shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-duration'
import type { NativeChatThoughtTimes } from '#shared/native-chat/tools/native-chat-live-step'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

/** A bright copy of a live label's words, seen only in a band sweeping over the muted ones. The label
 *  is its `relative` box, whose wrapping and cut it shares. */
export function NativeChatLiveSweep({ words }: { words: string }): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-native-chat-find-skip
      ref={observeOffscreenAnimation}
      onAnimationStart={handleShimmerAnimationStart}
      className="pointer-events-none absolute inset-0 select-none overflow-hidden text-ellipsis text-transparent shimmer shimmer-color-foreground shimmer-angle-0 shimmer-spread-9 shimmer-duration-2200 shimmer-steps-30 motion-reduce:hidden forced-colors:hidden"
    >
      {words}
    </span>
  )
}

/** The live turn's newest step: the call running now, or none while it is quiet. */
export type NativeChatLiveStep = {
  call: NativeChatToolCallBlock | undefined
  /** This client's time for the step's start. */
  startedAt: number | null
}

export const NativeChatLiveStepContext = createContext<NativeChatLiveStep>({
  call: undefined,
  startedAt: null
})

/** Apart from the live step, so a finished thought redraws only when a thought's time changes. */
export const NativeChatThoughtTimesContext = createContext<NativeChatThoughtTimes | undefined>(
  undefined
)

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

export function NativeChatLiveStepScope(props: {
  step: NativeChatLiveStep
  thoughtTimes?: NativeChatThoughtTimes
  children: ReactNode
}) {
  const [textsAppearing, setTextsAppearing] = useState(0)
  return (
    <NativeChatLiveStepContext value={props.step}>
      <CountTextContext value={setTextsAppearing}>
        <NativeChatTextsAppearingContext value={textsAppearing}>
          <NativeChatThoughtTimesContext value={props.thoughtTimes}>
            {props.children}
          </NativeChatThoughtTimesContext>
        </NativeChatTextsAppearingContext>
      </CountTextContext>
    </NativeChatLiveStepContext>
  )
}

/** How long the running call has run. */
export function NativeChatLiveClock(): React.JSX.Element {
  const t = useTranslate()
  const { startedAt } = useContext(NativeChatLiveStepContext)
  const seconds = useNativeChatElapsedSeconds(startedAt, true)
  return (
    <span aria-hidden className="-ms-0.5 shrink-0 text-sm tabular-nums text-chat-foreground-faint">
      {formatNativeChatDuration(seconds, t)}
    </span>
  )
}

/** Counts from when the turn went quiet. */
export function NativeChatThinkingLabel({
  startedAt
}: {
  startedAt: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const seconds = useNativeChatElapsedSeconds(startedAt, true)
  const words = t('components.native-chat.status.thinkingFor', 'Thinking for {{duration}}', {
    duration: formatNativeChatDuration(seconds, t)
  })
  return (
    <span aria-hidden>
      {words}
      <NativeChatLiveSweep words={words} />
    </span>
  )
}
