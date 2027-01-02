import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatNativeChatLiveToolLabel } from '#shared/native-chat/tools/native-chat-tool-line-label'
import { pairToolBlocks } from '#shared/native-chat/tools/native-chat-tool-pairs'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import {
  LONG_PAUSE_SECONDS,
  NativeChatLiveSweep,
  NativeChatRunClock,
  useNativeChatPauseInRun,
  type NativeChatLiveStep
} from '../../conversation/turns/NativeChatLiveClock'
import { useNativeChatElapsedSeconds } from '../../conversation/turns/use-native-chat-elapsed-seconds'
import { nativeChatToolRowVerb } from '../lines/native-chat-tool-line-label'
import { NativeChatToolRunCallCounts } from './NativeChatToolRunCallCounts'
import { useNativeChatShownCall } from './use-native-chat-shown-call'

type LiveRunLine = {
  call: NativeChatToolCallBlock
  running: boolean
  named: ReturnType<typeof formatNativeChatLiveToolLabel>
  callStartedAt: number | null
  pause: NativeChatLiveStep['pause']
}

/** Keeps the named call steady across brief collapsed inter-tool pauses, then yields to the activity line. */
export function useNativeChatLiveRunLine(
  work: readonly NativeChatBlock[],
  { live, open, step }: { live: boolean; open: boolean; step: NativeChatLiveStep | undefined }
): LiveRunLine | undefined {
  const t = useTranslate()
  const shown = useNativeChatShownCall(work, live)
  const pause =
    shown && !shown.running && step?.pause && work.includes(step.pause.call)
      ? step.pause
      : undefined
  const pauseSeconds = useNativeChatElapsedSeconds(pause?.startedAt ?? null, pause !== undefined)
  const yieldToActivityLine =
    shown !== undefined &&
    !shown.running &&
    (open ||
      pause?.thoughtId !== undefined ||
      (pause !== undefined && pauseSeconds >= LONG_PAUSE_SECONDS))
  useNativeChatPauseInRun(shown === undefined || yieldToActivityLine ? null : 'collapsed')
  // The live step follows the newest call, so the named one keeps the start it had when it was newest.
  const [started, setStarted] = useState<{ key: string; at: number }>()
  const stepStartedAt = shown?.running && step?.call === shown.call ? step.startedAt : null
  if (shown && stepStartedAt !== null && started?.key !== shown.key) {
    setStarted({ key: shown.key, at: stepStartedAt })
  }
  if (!shown || yieldToActivityLine) {
    return undefined
  }
  const { call, key, running } = shown
  const result =
    !running && call.state === undefined
      ? pairToolBlocks(work).find((pair) => pair.call === call)?.result
      : undefined
  return {
    call,
    running,
    named: formatNativeChatLiveToolLabel(call, {
      running,
      result,
      translateVerb: (verb) => nativeChatToolRowVerb(verb, t)
    }),
    callStartedAt: running ? (started?.key === key ? started.at : stepStartedAt) : null,
    pause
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
          'relative min-w-0 text-sm leading-relaxed',
          line.running ? 'text-muted-foreground' : 'text-chat-foreground-faint',
          found === null ? 'truncate' : 'break-words'
        )}
      >
        {found ?? label}
        {line.running ? <NativeChatLiveSweep words={label} /> : null}
      </span>
      <NativeChatToolRunCallCounts failed={failed} interrupted={interrupted} />
      <NativeChatRunClock callStartedAt={line.callStartedAt} pause={line.pause} />
    </>
  )
}
