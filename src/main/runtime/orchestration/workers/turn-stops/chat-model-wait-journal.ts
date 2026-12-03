import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatModelWaitJournal = {
  /** Reports changed and removed ids, or null on journal replacement. */
  observe: (
    sessionId: string,
    onItems: (itemIds: readonly string[] | null, removedIds?: ReadonlySet<string>) => void,
    onRunningTool: (item: AgentJournalRenderItem) => void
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
      if (current()) {
        reading.delete(itemId)
        if (pending.changed) {
          readChatModelWaitItem(journal, sessionId, reading, itemId, onItem)
        }
      }
    })
}

export const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems, onRunningTool) => {
    const warn = (error: unknown) =>
      console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    let seed: { abort: AbortController; changed: Set<string> } | undefined
    const release = getStructuredAgentSessionHost()?.observeConversationPublications(sessionId, {
      next: ({ kind, journal, commit }) => {
        if (kind === 'reset') {
          seed?.abort.abort()
          seed = journal ? { abort: new AbortController(), changed: new Set() } : undefined
          const current = seed
          onItems(null)
          if (journal && current && !current.abort.signal.aborted) {
            const { signal } = current.abort
            void journal.reads
              .visitItems(
                { kinds: ['tool-call'], running: true, outputs: 'preview', signal },
                (id, _sequence, _body, _attribution, item) => {
                  if (!signal.aborted && !current.changed.has(id)) {
                    onRunningTool(item)
                  }
                }
              )
              .catch((error: unknown) => {
                if (!signal.aborted) {
                  warn(error)
                }
              })
              .finally(() => {
                if (seed === current) {
                  seed = undefined
                }
              })
          }
        } else if (commit) {
          const removedIds = commit.publication?.removedItemIds
          let removed = removedIds?.length ? new Set(removedIds) : undefined
          const changed: string[] = []
          for (const item of commit.items) {
            seed?.changed.add(item.itemId)
            if (item.deleted) {
              removed ??= new Set()
              removed.add(item.itemId)
            } else {
              changed.push(item.itemId)
            }
          }
          if (changed.length || removed?.size) {
            removed?.forEach((id) => seed?.changed.add(id))
            onItems(changed, removed)
          }
        }
      },
      error: warn
    })
    return () => {
      seed?.abort.abort()
      release?.()
    }
  },
  item: async (sessionId, itemId) =>
    (await getStructuredAgentSessionHost()?.approvalPrompt(sessionId, itemId)) ?? null
}
