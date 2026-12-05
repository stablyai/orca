import { useMemo } from 'react'
import type { AgentSessionLatestTurn } from '../../../../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { withNativeChatCutTurnNotices } from '../../../../../../shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { useNativeChatContextClearFloor } from '../../conversation/projection/use-native-chat-context-clear-floor'
import { useStructuredAgentSessionMessages } from '../../conversation/projection/use-structured-agent-session-messages'
import type { StructuredAgentSessionLoadOlder } from './read/structured-agent-session-read-owner-contract'
import { useStructuredAgentSessionTranscriptPending } from './delivery/use-structured-agent-session-transcript-pending'
import { useStructuredAgentSessionHistoryWindow } from './read/use-structured-agent-session-history-window'

type TranscriptPending = ReturnType<typeof useStructuredAgentSessionTranscriptPending>
type PendingInputs = Parameters<typeof useStructuredAgentSessionTranscriptPending>
const NO_PENDING: TranscriptPending = []

type Paging = {
  hasOlder: boolean
  loadingOlder: boolean
  olderHistoryGeneration: number
  loadOlder: StructuredAgentSessionLoadOlder
}

/** The rows the transcript draws: the live tail with its pending sends, or an older window alone. */
export function useStructuredAgentSessionTranscript({
  target,
  sessionId,
  epoch,
  agentName,
  live
}: {
  target: RuntimeClientTarget
  sessionId: string
  epoch: string | null
  agentName: string
  live: Paging & {
    chat: PendingInputs[0] & {
      journalItems: readonly AgentJournalRenderItem[]
      submissions: AgentJournalSubmission[]
      retryActivityTurnIds?: readonly string[]
      latestTurn?: AgentSessionLatestTurn | null
    }
    sends: PendingInputs[1]
    isWorking: boolean
    /** A shared agent's held messages, drawn after the sends. */
    held: PendingInputs[3]
  }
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
  const contextClear = useNativeChatContextClearFloor(epoch, shown?.items ?? chat.journalItems)
  // Project since the latest /clear and add a notice only for cut turns without an explaining row.
  const transcriptItems = useMemo(
    () => withNativeChatCutTurnNotices(contextClear.rows, { agentName }),
    [agentName, contextClear.rows]
  )
  const submissions = shown?.submissions ?? chat.submissions
  const messages = useStructuredAgentSessionMessages(
    transcriptItems,
    shown ? NO_PENDING : pending,
    submissions,
    shown
      ? undefined
      : { retryActivityTurnIds: chat.retryActivityTurnIds, latestTurn: chat.latestTurn }
  )
  const paging: Paging = shown
    ? {
        hasOlder: shown.hasOlder,
        loadingOlder: window.loadingOlder,
        // Negative: keyed apart from the live tail's pages, so a window's paging starts fresh.
        olderHistoryGeneration: -window.generation,
        loadOlder: window.loadOlder
      }
    : live
  return {
    contextClear,
    transcriptItems,
    messages,
    submissions,
    paging: {
      hasOlder: paging.hasOlder,
      loadingOlder: paging.loadingOlder,
      olderHistoryGeneration: paging.olderHistoryGeneration,
      loadOlder: paging.loadOlder
    },
    historyWindow: { open: window.open, returnToLive: window.returnToLive, shown: shown !== null }
  }
}
