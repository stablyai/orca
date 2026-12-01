import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatModelWaitJournal = {
  /** Calls `onItems` with the ids each commit changed, or null when the journal was replaced
   *  (nothing seen before still holds); returns the unsubscribe. */
  observe: (sessionId: string, onItems: (itemIds: readonly string[] | null) => void) => () => void
  item: (sessionId: string, itemId: string) => Promise<AgentJournalRenderItem | null>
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
        const ids = publication.commit?.items.flatMap((item) => (item.deleted ? [] : [item.itemId]))
        if (ids?.length) {
          onItems(ids)
        }
      },
      error: (error) =>
        console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    })
  },
  // The host's item read serves any item, not only approvals.
  item: async (sessionId, itemId) =>
    (await getStructuredAgentSessionHost()?.approvalPrompt(sessionId, itemId)) ?? null
}
