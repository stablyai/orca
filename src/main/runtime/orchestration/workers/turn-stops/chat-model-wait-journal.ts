import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import { isRunningAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { SqlAgentSessionJournal } from '../../../../native-chat/agent-session-journal/store/journal-sql-store'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type JournalSeed = {
  abort: AbortController
  changed: Set<string>
}

export type ChatModelWaitJournal = {
  /** Reports one commit's changed rows and removals, or null on journal replacement. */
  observe: (
    sessionId: string,
    onItems: (
      items: readonly AgentJournalRenderItem[] | null,
      removedIds?: readonly string[]
    ) => void,
    /** `incomplete`: the running tools could not be read, so none running is unproven. */
    onSeed: (state: 'ready' | 'ended' | 'incomplete') => void,
    /** `any`: seeds running tools of every agent and scope, not only the root turn's own. */
    tools?: 'root' | 'any'
  ) => () => void
  /** Calls `onRetry` on each live retry the chat shows outside its journal (a busy agent retrying). */
  observeRetries?: (sessionId: string, onRetry: () => void) => () => void
}

export const hostJournal: ChatModelWaitJournal = {
  observeRetries: (sessionId, onRetry) =>
    getStructuredAgentSessionHost()?.observeRetries(sessionId, onRetry) ?? (() => {}),
  observe: (sessionId, onItems, onSeed, tools = 'root') => {
    const seeds = (item: AgentJournalRenderItem, turnItemId: string | undefined) =>
      tools === 'any' ||
      (isRootAgentJournalItem(item) &&
        item.turnScope?.kind === 'turn' &&
        item.turnScope.turnItemId === turnItemId)
    const warn = (error: unknown) =>
      console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    let seed: JournalSeed | undefined
    // Tools of any agent outlive a turn, so a failed scan of them stays owed past a new turn.
    let scanOwed = false
    const start = async (journal: SqlAgentSessionJournal): Promise<void> => {
      const current: JournalSeed = { abort: new AbortController(), changed: new Set() }
      seed = current
      const { signal } = current.abort
      try {
        const running = await journal.reads.runningTurn({ signal, root: true })
        if (signal.aborted) {
          return
        }
        // Every agent's tools are read even with no root turn yet: one may start during the scan.
        const rootItemId = running?.item.itemId
        if (rootItemId !== undefined || tools === 'any') {
          const turnChanged = rootItemId === undefined || current.changed.has(rootItemId)
          // The tool scan reads changes committed while the running turn was being looked up.
          current.changed.clear()
          if (running && !turnChanged) {
            onItems([running.item])
          }
          // A shortened wait drops the helpers it names, so it is read whole after the scan.
          const shortenedWaits: string[] = []
          await journal.reads.visitItems(
            { kinds: ['tool-call'], running: true, outputs: 'preview', signal },
            (id, _sequence, body, _attribution, item) => {
              if (!signal.aborted && !current.changed.has(id) && seeds(item, rootItemId)) {
                if (item.shortened && body.kind === 'tool-call' && body.name === 'wait_agent') {
                  shortenedWaits.push(id)
                } else {
                  onItems([item])
                }
              }
            }
          )
          for (const id of shortenedWaits) {
            if (signal.aborted) {
              return
            }
            const whole = await journal.reads.item(id)
            if (signal.aborted) {
              return
            }
            // A change committed meanwhile was reported by its own publication.
            if (whole && !current.changed.has(id)) {
              onItems([whole])
            }
          }
        }
        if (!signal.aborted) {
          scanOwed = false
          onSeed('ready')
        }
      } catch (error) {
        if (!signal.aborted) {
          warn(error)
          scanOwed = tools === 'any'
          onSeed('incomplete')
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
          const newTurn = items.some(
            (item) =>
              item.revision === 1 &&
              isRootAgentJournalItem(item) &&
              isRunningAgentJournalTurn(item.body)
          )
          // Tools of any agent outlive a turn, so their scan goes on and reports ready itself.
          const restartsSeed = newTurn && !(seed && tools === 'any')
          if (restartsSeed) {
            seed?.abort.abort()
            seed = undefined
          } else if (seed) {
            for (const item of items) {
              if (
                item.revision > 1 &&
                (isRootAgentJournalItem(item) ||
                  (tools === 'any' && item.body.kind === 'tool-call')) &&
                (item.body.kind === 'tool-call' ||
                  item.body.kind === 'turn' ||
                  item.body.kind === 'status')
              ) {
                seed.changed.add(item.itemId)
              }
            }
            for (const id of removedItemIds ?? []) {
              seed.changed.add(id)
            }
          }
          if (items.length || removedItemIds?.length) {
            onItems(items, removedItemIds)
          }
          if (restartsSeed && !scanOwed) {
            onSeed('ready')
          } else if (restartsSeed && journal) {
            void start(journal)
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
