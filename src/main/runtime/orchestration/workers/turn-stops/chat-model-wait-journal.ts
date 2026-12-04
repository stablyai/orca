import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { SqlAgentSessionJournal } from '../../../../native-chat/agent-session-journal/journal-sql-store'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

// A stalled reader cannot retain an unbounded log of mutations.
const MAX_SEED_INVALIDATIONS = 256

type JournalSeed = {
  abort: AbortController
  changed: Set<string>
  sawTurnStart: boolean
  retry: () => void
}

export type ChatModelWaitJournal = {
  /** Reports one commit's changed rows and removals, or null on journal replacement. */
  observe: (
    sessionId: string,
    onItems: (
      items: readonly AgentJournalRenderItem[] | null,
      removedIds?: readonly string[]
    ) => void,
    onSeed: (state: 'ready' | 'ended' | (() => void)) => void
  ) => () => void
}

export const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems, onSeed) => {
    const warn = (error: unknown) =>
      console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    let seed: JournalSeed | undefined
    const defer = (current: JournalSeed) => {
      current.abort.abort()
      seed = undefined
      onSeed(current.retry)
    }
    const start = async (journal: SqlAgentSessionJournal): Promise<void> => {
      const current: JournalSeed = {
        abort: new AbortController(),
        changed: new Set(),
        sawTurnStart: false,
        retry: () => void start(journal)
      }
      seed = current
      const { signal } = current.abort
      try {
        const running = await journal.reads.runningTurn(signal)
        if (signal.aborted) {
          return
        }
        if (running) {
          const turnItemId = running.item.itemId
          if (!current.sawTurnStart && !current.changed.has(turnItemId)) {
            onItems([running.item])
          }
          await journal.reads.visitItems(
            { kinds: ['tool-call'], running: true, turnItemId, outputs: 'preview', signal },
            (id, _sequence, _body, _attribution, item) => {
              if (!signal.aborted && !current.changed.has(id)) {
                onItems([item])
              }
            }
          )
        }
        if (!signal.aborted) {
          onSeed('ready')
        }
      } catch (error) {
        if (!signal.aborted) {
          warn(error)
          defer(current)
        }
      } finally {
        if (seed === current) {
          seed = undefined
        }
      }
    }
    const host = getStructuredAgentSessionHost()
    if (!host) {
      onSeed('ended')
      return () => {}
    }
    const release = host.observeConversationPublications(sessionId, {
      next: ({ kind, journal, commit }) => {
        if (kind === 'reset' || kind === 'detach' || kind === 'end') {
          seed?.abort.abort()
          seed = undefined
          onItems(null)
          if (kind === 'end') {
            onSeed('ended')
          } else if (journal) {
            void start(journal)
          }
        } else if (commit?.publication) {
          const { items, removedItemIds } = commit.publication
          const current = seed
          if (current) {
            current.sawTurnStart ||= items.some(
              (item) =>
                isRootAgentJournalItem(item) && readAgentJournalTurn(item.body)?.state === 'running'
            )
            const invalidate = (id: string): boolean => {
              current.changed.add(id)
              return current.changed.size >= MAX_SEED_INVALIDATIONS
            }
            if (
              items.some(({ itemId, revision }) => revision > 1 && invalidate(itemId)) ||
              removedItemIds?.some(invalidate)
            ) {
              defer(current)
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
      release()
    }
  }
}
