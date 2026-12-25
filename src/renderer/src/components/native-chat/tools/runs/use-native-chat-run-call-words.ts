import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatCallStartedAt,
  nativeChatRunningCall
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { describeLatestToolCall } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import type { nativeChatToolRunHeader } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import type { nativeChatLoneRunCommand } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-sentence'
import { nativeChatLiveCallWords } from './native-chat-tool-run-label'

/** What a run's header says of its calls. Between its calls a live run reads as finished. */
export function useNativeChatRunCallWords(
  {
    work,
    live,
    callCount,
    latestCallLabel,
    latestCallCommand
  }: ReturnType<typeof nativeChatToolRunHeader>,
  loneCommand: ReturnType<typeof nativeChatLoneRunCommand>
): {
  running: boolean
  /** When the running call started, if its host recorded it. */
  startedAt: number | null
  /** A lone call names itself instead of its count. */
  ownWords: string | null
  /** The newest call, beside the count. */
  callLabel: string | null
  callCommand: string | null
} {
  const t = useTranslate()
  const call = useMemo(() => (live ? nativeChatRunningCall(work) : undefined), [live, work])
  return useMemo(() => {
    if (!call) {
      const ownWords = loneCommand?.text || null
      return {
        running: false,
        startedAt: null,
        ownWords,
        callLabel: ownWords === null ? latestCallLabel : null,
        callCommand: latestCallCommand
      }
    }
    const ownWords = callCount === 1 ? nativeChatLiveCallWords(call, t) : null
    const { label, command } = describeLatestToolCall(call)
    return {
      running: true,
      startedAt: nativeChatCallStartedAt(call),
      ownWords,
      callLabel: ownWords === null ? label : null,
      callCommand: command
    }
  }, [call, callCount, latestCallCommand, latestCallLabel, loneCommand, t])
}
