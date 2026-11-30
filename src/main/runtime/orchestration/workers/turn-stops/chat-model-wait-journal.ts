import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatModelWaitJournal = {
  /** Calls `onItems` with the ids each commit changed and where the journal stands after it, or
   *  null when the journal was replaced (nothing seen before still holds); returns the unsubscribe. */
  observe: (
    sessionId: string,
    onItems: (itemIds: readonly string[] | null, cursor?: AgentJournalCursor) => void
  ) => () => void
  item: (sessionId: string, itemId: string) => Promise<AgentJournalRenderItem | null>
  /** Where the journal stands: any write moves it. */
  head: (sessionId: string) => Promise<AgentJournalCursor | null>
  latestTurn: (sessionId: string) => Promise<AgentSessionLatestTurn | null>
}

export const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems) => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return () => {}
    }
    return host.observeConversationPublications(sessionId, {
      next: (publication) => {
        if (publication.kind === 'reset') {
          onItems(null)
          return
        }
        const { commit } = publication
        if (commit) {
          onItems(
            commit.items.flatMap((item) => (item.deleted ? [] : [item.itemId])),
            commit.cursor
          )
        }
      },
      error: (error) =>
        console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    })
  },
  // The host's item read serves any item, not only approvals.
  item: async (sessionId, itemId) =>
    (await getStructuredAgentSessionHost()?.approvalPrompt(sessionId, itemId)) ?? null,
  head: async (sessionId) =>
    (await getStructuredAgentSessionHost()?.reads.journalCursor(sessionId)) ?? null,
  latestTurn: async (sessionId) =>
    (await getStructuredAgentSessionHost()?.reads.latestTurn(sessionId)) ?? null
}
