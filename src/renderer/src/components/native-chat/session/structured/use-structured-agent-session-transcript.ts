import { useCallback, useMemo } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { withNativeChatCutTurnNotices } from '#shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { useNativeChatContextClearFloor } from '../../conversation/projection/use-native-chat-context-clear-floor'
import { useStructuredAgentSessionMessages } from '../../conversation/projection/use-structured-agent-session-messages'
import type { StructuredAgentSessionLoadOlder } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'
import { useStructuredAgentSessionTranscriptPending } from './delivery/use-structured-agent-session-transcript-pending'
import { useStructuredAgentSessionHistoryWindow } from './read/use-structured-agent-session-history-window'
import type { StreamedReply } from './read/streamed-reply-hold'
import { streamedRowsFromFloor } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'

type TranscriptPending = ReturnType<typeof useStructuredAgentSessionTranscriptPending>
type PendingInputs = Parameters<typeof useStructuredAgentSessionTranscriptPending>
const NO_PENDING: TranscriptPending = []

type Paging = {
  hasOlder: boolean
  loadingOlder: boolean
  olderHistoryGeneration: number
  transcriptGeneration?: number
  loadOlder: StructuredAgentSessionLoadOlder
}

/** The rows the transcript draws: the live tail with its pending sends, or an older window alone. */
export function useStructuredAgentSessionTranscript({
  target,
  sessionId,
  epoch,
  agentName,
  live,
  streamedFrom = null
}: {
  target: RuntimeClientTarget
  sessionId: string
  epoch: string | null
  agentName: string
  live: Paging & {
    chat: PendingInputs[0] & {
      journalItems: readonly AgentJournalRenderItem[]
      submissions: AgentJournalSubmission[]
    }
    sends: PendingInputs[1]
    isWorking: boolean
    /** A shared agent's held messages, drawn after the sends. */
    held: PendingInputs[3]
  }
  /** The read whose reply text runs ahead of `live`, for a view that holds it. */
  streamedFrom?: StreamedReply['owner'] | null
}) {
  const { chat } = live
  const pending = useStructuredAgentSessionTranscriptPending(
    chat,
    live.sends,
    live.isWorking,
    live.held
  )
  const window = useStructuredAgentSessionHistoryWindow(target, sessionId, epoch)
  const shown = window.state
  const contextClear = useNativeChatContextClearFloor(
    epoch,
    shown?.items ?? chat.journalItems,
    shown ? chat.journalItems : undefined
  )
  // Project since the latest /clear and add a notice only for cut turns without an explaining row.
  const transcriptItems = useMemo(
    () => withNativeChatCutTurnNotices(contextClear.rows, { agentName }),
    [agentName, contextClear.rows]
  )
  const submissions = shown?.submissions ?? chat.submissions
  const { messages, project } = useStructuredAgentSessionMessages(
    transcriptItems,
    shown ? NO_PENDING : pending,
    submissions
  )
  const { floor } = contextClear
  const { journalItems } = chat
  // An older window's rows are settled.
  const streamsFrom = shown ? null : streamedFrom
  const streamedRows = useCallback(
    (items: readonly AgentJournalRenderItem[]) =>
      withNativeChatCutTurnNotices(streamedRowsFromFloor(items, floor), { agentName }),
    [agentName, floor]
  )
  const streamedReply = useMemo<StreamedReply | null>(
    () =>
      streamsFrom && {
        owner: streamsFrom,
        items: journalItems,
        transcript: { journalItems: transcriptItems, messages },
        rows: streamedRows,
        project: (items) => {
          const rows = streamedRows(items)
          return { journalItems: rows, messages: project(rows, pending, submissions) }
        }
      },
    [
      journalItems,
      messages,
      pending,
      project,
      streamedRows,
      streamsFrom,
      submissions,
      transcriptItems
    ]
  )
  const paging: Paging = shown
    ? {
        hasOlder: shown.hasOlder,
        loadingOlder: window.loadingOlder,
        // Negative: keyed apart from the live tail's pages, so a window's paging starts fresh.
        olderHistoryGeneration: -window.generation,
        transcriptGeneration: -window.generation,
        loadOlder: window.loadOlder
      }
    : live
  return {
    contextClear,
    transcriptItems,
    messages,
    streamedReply,
    submissions,
    paging: {
      hasOlder: paging.hasOlder,
      loadingOlder: paging.loadingOlder,
      olderHistoryGeneration: paging.olderHistoryGeneration,
      transcriptGeneration: paging.transcriptGeneration,
      loadOlder: paging.loadOlder
    },
    historyWindow: {
      open: window.open,
      returnToLive: window.returnToLive,
      beginQuestionLive: window.beginQuestionLive,
      shown: shown !== null,
      endIsFixed: window.endIsFixed
    }
  }
}
