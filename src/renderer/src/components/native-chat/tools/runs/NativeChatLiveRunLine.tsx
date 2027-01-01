import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { describeLatestToolCall } from '#shared/native-chat/tools/native-chat-tool-activity'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import {
  NativeChatLiveSweep,
  NativeChatRunClock,
  useNativeChatPauseInRun,
  type NativeChatLiveStep
} from '../../conversation/turns/NativeChatLiveClock'
import { NativeChatToolRunCallCounts } from './NativeChatToolRunCallCounts'
import { useNativeChatShownCall } from './use-native-chat-shown-call'

type LiveRunLine = {
  call: NativeChatToolCallBlock
  named: ReturnType<typeof describeLatestToolCall>
  callStartedAt: number | null
  pause: NativeChatLiveStep['pause']
}

/** A live run's line names a call and nothing else, opened or not: its count, tense and pauses would
 *  each move or swap it. */
export function useNativeChatLiveRunLine(
  work: readonly NativeChatBlock[],
  { live, open, step }: { live: boolean; open: boolean; step: NativeChatLiveStep | undefined }
): LiveRunLine | undefined {
  const shown = useNativeChatShownCall(work, live)
  useNativeChatPauseInRun(shown === undefined ? null : open ? 'opened' : 'collapsed')
  // The live step follows the newest call, so the named one keeps the start it had when it was newest.
  const [started, setStarted] = useState<{ key: string; at: number }>()
  const stepStartedAt = shown?.running && step?.call === shown.call ? step.startedAt : null
  if (shown && stepStartedAt !== null && started?.key !== shown.key) {
    setStarted({ key: shown.key, at: stepStartedAt })
  }
  if (!shown) {
    return undefined
  }
  const { call, key, running } = shown
  const pause = !running && step?.pause && work.includes(step.pause.call) ? step.pause : undefined
  return {
    call,
    named: describeLatestToolCall(call),
    callStartedAt: running ? (started?.key === key ? started.at : stepStartedAt) : null,
    // Opened, the pause's thoughts can be read, on the line below.
    pause: open && pause?.thoughtId !== undefined ? undefined : pause
  }
}

export function NativeChatLiveRunLine({
  line,
  found,
  failed,
  interrupted
}: {
  line: LiveRunLine
  /** The words with a Find match in them. */
  found: ReactNode
  failed: number
  interrupted: number
}): React.JSX.Element {
  const { label } = line.named
  return (
    <>
      <span
        className={cn(
          'relative min-w-0 text-sm leading-relaxed text-muted-foreground',
          found === null ? 'truncate' : 'break-words'
        )}
      >
        {found ?? label}
        <NativeChatLiveSweep words={label} />
      </span>
      <NativeChatToolRunCallCounts failed={failed} interrupted={interrupted} />
      <NativeChatRunClock callStartedAt={line.callStartedAt} pause={line.pause} />
    </>
  )
}
