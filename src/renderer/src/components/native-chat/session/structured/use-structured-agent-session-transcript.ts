import { useMemo } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { withNativeChatCutTurnNotices } from '../../../../../../shared/native-chat/transcript/turns/native-chat-cut-turn-notice'
import { useNativeChatContextClearFloor } from '../../conversation/projection/use-native-chat-context-clear-floor'
import { useStructuredAgentSessionMessages } from '../../conversation/projection/use-structured-agent-session-messages'
import type { StructuredAgentSessionLoadOlder } from './read/structured-agent-session-read-owner-contract'
import type { useStructuredAgentSessionTranscriptPending } from './delivery/use-structured-agent-session-transcript-pending'
import { useStructuredAgentSessionHistoryWindow } from './read/use-structured-agent-session-history-window'

type TranscriptPending = ReturnType<typeof useStructuredAgentSessionTranscriptPending>
const NO_PENDING: TranscriptPending = []

type Paging = {
  hasOlder: boolean
  loadingOlder: boolean
  /** Older pages that added rows; a window counts none, so only the live tail holds turns open. */
  olderPages?: number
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
    items: readonly AgentJournalRenderItem[]
    submissions: AgentJournalSubmission[]
    pending: TranscriptPending
  }
}) {
  const window = useStructuredAgentSessionHistoryWindow(target, sessionId, epoch)
  const shown = window.state
  const contextClear = useNativeChatContextClearFloor(epoch, shown?.items ?? live.items)
  // Project since the latest /clear and add a notice only for cut turns without an explaining row.
  const transcriptItems = useMemo(
    () => withNativeChatCutTurnNotices(contextClear.rows, { agentName }),
    [agentName, contextClear.rows]
  )
  const submissions = shown?.submissions ?? live.submissions
  const messages = useStructuredAgentSessionMessages(
    transcriptItems,
    shown ? NO_PENDING : live.pending,
    submissions
  )
  const paging: Paging = shown
    ? {
        hasOlder: shown.hasOlder,
        loadingOlder: window.loadingOlder,
        olderPages: 0,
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
      olderPages: paging.olderPages,
      olderHistoryGeneration: paging.olderHistoryGeneration,
      loadOlder: paging.loadOlder
    },
    historyWindow: { open: window.open, returnToLive: window.returnToLive, shown: shown !== null }
  }
}
