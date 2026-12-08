import {
  backgroundTaskBlocks,
  isSettledBackgroundTaskState
} from '../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { isBackgroundTaskBlock } from '../../../../../shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

export type ChatBackgroundTaskMeta = {
  command: string
  isDaemon?: boolean
}
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { isRunningAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { SqlAgentSessionJournal } from '../../../../native-chat/agent-session-journal/journal-sql-store'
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
    onSeed: (state: 'ready' | 'ended') => void
  ) => () => void
}

export const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems, onSeed) => {
    const warn = (error: unknown) =>
      console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    let seed: JournalSeed | undefined
    const start = async (journal: SqlAgentSessionJournal): Promise<void> => {
      const current: JournalSeed = { abort: new AbortController(), changed: new Set() }
      seed = current
      const { signal } = current.abort
      try {
        const running = await journal.reads.runningTurn({ signal, root: true })
        if (signal.aborted) {
          return
        }
        if (running) {
          const turnChanged = current.changed.has(running.item.itemId)
          // The tool scan reads changes committed while the running turn was being looked up.
          current.changed.clear()
          if (!turnChanged) {
            onItems([running.item])
          }
          // Shortened wait_agent rows and live background-task rows (preview strips label/startedAt/isDaemon)
          // are read whole after the scan.
          const wholeIds: string[] = []
          await journal.reads.visitItems(
            {
              kinds: ['tool-call', 'message'],
              running: true,
              liveWork: true,
              outputs: 'preview',
              signal
            },
            (id, _sequence, body, _attribution, item) => {
              if (signal.aborted || current.changed.has(id) || !isRootAgentJournalItem(item)) {
                return
              }
              const sameTurn =
                item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === running.item.itemId
              if (body.kind === 'tool-call' && sameTurn) {
                if (item.shortened && body.name === 'wait_agent') {
                  wholeIds.push(id)
                } else {
                  onItems([item])
                }
              } else if (
                body.kind === 'message' &&
                (sameTurn || item.turnScope?.kind !== 'turn') &&
                body.blocks.some(isBackgroundTaskBlock)
              ) {
                wholeIds.push(id)
              }
            }
          )
          for (const id of wholeIds) {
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
          onSeed('ready')
        }
      } catch (error) {
        if (!signal.aborted) {
          warn(error)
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
          if (newTurn) {
            seed?.abort.abort()
            seed = undefined
          } else if (seed) {
            for (const item of items) {
              if (
                item.revision > 1 &&
                isRootAgentJournalItem(item) &&
                (item.body.kind === 'tool-call' ||
                  item.body.kind === 'turn' ||
                  item.body.kind === 'status' ||
                  item.body.kind === 'message')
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
          if (newTurn) {
            onSeed('ready')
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

export async function readLiveChatBackgroundTasks(
  sessionId: string
): Promise<ChatBackgroundTaskMeta[]> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  try {
    const reads = await host.journalReads(sessionId)
    const ids: string[] = []
    await reads.visitItems(
      { kinds: ['message'], liveWork: true, outputs: 'preview' },
      (id, _s, body, _a, item) => {
        if (
          isRootAgentJournalItem(item) &&
          body.kind === 'message' &&
          body.blocks.some(isBackgroundTaskBlock)
        ) {
          ids.push(id)
        }
      }
    )
    const rows = await Promise.all(ids.map((id) => reads.item(id)))
    return rows.flatMap((row) =>
      row?.body.kind !== 'message'
        ? []
        : backgroundTaskBlocks(row.body.blocks)
            .filter((block) => !isSettledBackgroundTaskState(block.state))
            .map(({ label: command, isDaemon }) => ({ command, isDaemon }))
    )
  } catch {
    return []
  }
}
