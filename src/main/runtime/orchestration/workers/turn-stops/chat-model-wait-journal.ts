import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatModelWaitJournal = {
  /** Reports changed and removed ids, or null on journal replacement. */
  observe: (
    sessionId: string,
    onItems: (itemIds: readonly string[] | null, removedIds?: ReadonlySet<string>) => void
  ) => () => void
  item: (sessionId: string, itemId: string) => Promise<AgentJournalRenderItem | null>
}

export type ChatModelWaitItemReads = Map<string, { changed: boolean }>

export function readChatModelWaitItem(
  journal: ChatModelWaitJournal,
  sessionId: string,
  reading: ChatModelWaitItemReads,
  itemId: string,
  onItem: (item: AgentJournalRenderItem) => void
): void {
  const pending = { changed: false }
  const current = () => reading.get(itemId) === pending
  reading.set(itemId, pending)
  void journal
    .item(sessionId, itemId)
    .then((item) => {
      if (item && current()) {
        onItem(item)
      }
    })
    .catch((error: unknown) => {
      console.warn('[orchestration] reading a chat model-wait item failed', sessionId, error)
    })
    .finally(() => {
      if (!current()) {
        return
      }
      reading.delete(itemId)
      if (pending.changed) {
        readChatModelWaitItem(journal, sessionId, reading, itemId, onItem)
      }
    })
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
        const commit = publication.commit
        if (!commit) {
          return
        }
        const removedIds = commit.publication?.removedItemIds
        let removed = removedIds?.length ? new Set(removedIds) : undefined
        const changed: string[] = []
        for (const item of commit.items) {
          if (item.deleted) {
            removed ??= new Set()
            removed.add(item.itemId)
          } else {
            changed.push(item.itemId)
          }
        }
        if (changed.length || removed?.size) {
          onItems(changed, removed)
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
