import { useMemo } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionOptimisticMessage } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { NativeChatProviderRetryVisibility } from '../../../../../../shared/native-chat/transcript/notices/native-chat-provider-retry-runs'
import { createDesktopStructuredAgentSessionMessageProjection } from './structured-agent-session-message-projection'
import { noteStreamedTextProjection } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'

export function useStructuredAgentSessionMessages(
  items: readonly AgentJournalRenderItem[],
  optimistic: readonly StructuredAgentSessionOptimisticMessage[],
  submissions: readonly AgentJournalSubmission[],
  retryVisibility?: NativeChatProviderRetryVisibility
) {
  const project = useMemo(() => createDesktopStructuredAgentSessionMessageProjection(), [])
  const retryActivityTurnIds = retryVisibility?.retryActivityTurnIds
  const latestTurn = retryActivityTurnIds?.length ? retryVisibility?.latestTurn : undefined
  return useMemo(
    // Linked to the last messages when only a reply's text moved, so turn structure holds.
    () =>
      noteStreamedTextProjection(
        items,
        [optimistic, submissions, retryActivityTurnIds, latestTurn],
        project(
          items,
          optimistic,
          submissions,
          retryActivityTurnIds ? { retryActivityTurnIds, latestTurn } : undefined
        )
      ),
    [items, optimistic, submissions, project, retryActivityTurnIds, latestTurn]
  )
}
