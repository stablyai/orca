import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatModelWaitJournal = {
  /** Reports one commit's changed rows and removals, or null on journal replacement. */
  observe: (
    sessionId: string,
    onItems: (
      items: readonly AgentJournalRenderItem[] | null,
      removedIds?: readonly string[]
    ) => void,
    onSeeded: () => void
  ) => () => void
}

export const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems, onSeeded) => {
    const warn = (error: unknown) =>
      console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    let seed: { abort: AbortController; changed: Set<string> } | undefined
    const release = getStructuredAgentSessionHost()?.observeConversationPublications(sessionId, {
      next: ({ kind, journal, commit }) => {
        if (kind === 'reset' || kind === 'detach' || kind === 'end') {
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
                    onItems([item])
                  }
                }
              )
              .then(() => {
                if (!signal.aborted) {
                  onSeeded()
                }
              })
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
        } else if (commit?.publication) {
          const { items, removedItemIds } = commit.publication
          if (seed) {
            for (const { itemId } of items) {
              seed.changed.add(itemId)
            }
            for (const id of removedItemIds ?? []) {
              seed.changed.add(id)
            }
          }
          if (items.length || removedItemIds?.length) {
            onItems(items, removedItemIds)
          }
        }
      },
      error: warn
    })
    return () => {
      seed?.abort.abort()
      release?.()
    }
  }
}
