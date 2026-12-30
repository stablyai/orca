import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { useTranslate } from '@/i18n/use-translate'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import type { NativeChatToolCallBlock } from '#shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-duration'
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

/** What "Thinking for" last showed while each thought was the newest, and the start it counted from,
 *  by thought; no seconds while nobody could see it. `heldUp`: a retry or a limit came while it was
 *  still open, so its own time holds that wait too. Written as the clock moves and read once the pause is over, so it redraws nothing. */
export type NativeChatShownPauses = Map<
  string,
  { startedAt: number | null; seconds?: number; heldUp?: boolean }
>

/** Whether the live line counted both without starting over: a retry or a limit between them does. */
export function nativeChatSharesPause(
  shown: NativeChatShownPauses,
  above: string,
  below: string
): boolean {
  const pause = shown.get(above)
  return pause !== undefined && pause.startedAt === shown.get(below)?.startedAt
}

/** The live turn's newest step: the call running now, or none while it is quiet. */
export type NativeChatLiveStep = {
  call: NativeChatToolCallBlock | undefined
  delayingCommand?: boolean
  previousPauseStart?: number
  /** This client's time for the step's start. */
  startedAt: number | null
  shownPauses: NativeChatShownPauses
  /** The chat is shown and caught up. */
  inView?: boolean
}

export const NativeChatLiveStepContext = createContext<NativeChatLiveStep>({
  call: undefined,
  startedAt: null,
  shownPauses: new Map()
})

export const NativeChatShownPausesContext = createContext<NativeChatShownPauses>(new Map())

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
          <NativeChatShownPausesContext value={props.step.shownPauses}>
            {props.children}
          </NativeChatShownPausesContext>
        </NativeChatTextsAppearingContext>
      </CountTextContext>
    </NativeChatLiveStepContext>
  )
}

function StepSeconds({ seconds }: { seconds: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span aria-hidden className="-ms-0.5 shrink-0 text-sm tabular-nums text-chat-foreground-faint">
      {formatNativeChatDuration(seconds, t)}
    </span>
  )
}

/** How long the running call has run. */
export function NativeChatLiveClock(): React.JSX.Element {
  const { startedAt } = useContext(NativeChatLiveStepContext)
  return <StepSeconds seconds={useNativeChatElapsedSeconds(startedAt, true)} />
}

/** How long the turn has waited for the agent's first output. */
export function NativeChatWaitingClock(props: { startedAt: number | null }): React.JSX.Element {
  return <StepSeconds seconds={useNativeChatElapsedSeconds(props.startedAt, true)} />
}

/** Beside the thoughts' own entries: what the line showed last, with or without a thought. */
const LAST_SHOWN = 'live-line'

/** Counts from when the turn went quiet. */
export function NativeChatThinkingLabel({
  startedAt,
  endedAt,
  thoughtId,
  headed
}: {
  startedAt: number | null
  endedAt?: number
  /** The pause's newest thought, once it has one. */
  thoughtId?: string
  /** Its headline stands beside it, so only the seconds are drawn, as a running command's. */
  headed?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const counted = useNativeChatElapsedSeconds(startedAt, endedAt === undefined)
  const { shownPauses, inView } = useContext(NativeChatLiveStepContext)
  // A line that fades out is drawn anew: it keeps the second the live one showed last.
  const [last] = useState(() => shownPauses.get(LAST_SHOWN))
  const shownLast = last?.startedAt === startedAt ? last.seconds : undefined
  const seconds =
    endedAt === undefined
      ? counted
      : (shownLast ?? Math.floor((endedAt - (startedAt ?? endedAt)) / 1000))
  useEffect(() => {
    const seen = inView && isWindowVisible()
    shownPauses.set(LAST_SHOWN, { startedAt, ...(seen ? { seconds } : {}) })
    const before = thoughtId === undefined ? undefined : shownPauses.get(thoughtId)
    // A clock that started over counts for a thought only once it is seen to go on: it may just be ending.
    if (thoughtId !== undefined && (!before || before.startedAt === startedAt || seconds > 0)) {
      const held = before?.heldUp ? before : undefined
      shownPauses.set(thoughtId, { ...held, startedAt, ...(seen ? { seconds } : {}) })
    }
  }, [thoughtId, seconds, shownPauses, startedAt, inView])
  if (headed) {
    return <StepSeconds seconds={seconds} />
  }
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
