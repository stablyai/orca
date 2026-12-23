import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { CodexSubagentExecutions } from '../../structured/background-work/codex-subagent-executions'
import {
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type ExpectedHistoryItem,
  type HistoryCatchUpBatchEntry
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { HistoryAnchor } from './codex-history-source-facts'

export function createCodexHistoryTurnBatch(input: {
  epoch: string
  threadId: string
  subagentExecutions?: CodexSubagentExecutions
}) {
  const registrations: [string, string | null][] = []
  const helperEnds: number[] = []
  const turnIds: string[] = []
  const batches = createHistoryCatchUpBatches(() => {}, { resumableGroups: true })
  const expected = new Set<string>()
  const dependencies = new Map<string, HistoryAnchor>()
  const writes = new Set<string>()
  const require = (anchor: HistoryAnchor) =>
    dependencies.set(
      JSON.stringify([anchor.key, anchor.saved.itemId, anchor.saved.revision]),
      anchor
    )
  const entries: HistoryCatchUpBatchEntry[] = []

  function resetTurn() {
    dependencies.clear()
    writes.clear()
    entries.length = 0
  }
  return {
    register(id: string, label: string | null) {
      registrations.push([id, label])
    },
    require,
    append(
      key: string,
      mutation: HistoryCatchUpBatchEntry['mutation'],
      saved: HistoryAnchor['saved'] | null
    ) {
      if (entries.length >= HISTORY_CATCH_UP_MAX_OPERATIONS) {
        throw new Error('too-large')
      }
      if (saved) {
        entries.push({
          mutation,
          expected: { canonicalItemId: saved.itemId, revision: saved.revision }
        })
        expected.add(JSON.stringify([key, saved.itemId, saved.revision]))
      } else {
        entries.push({ mutation })
      }
      writes.add(key)
    },
    completeTurn(turnId: string) {
      const anchors: ExpectedHistoryItem[] = []
      for (const [checked, anchor] of dependencies) {
        if (!writes.has(anchor.key) && !expected.has(checked)) {
          anchors.push({
            key: anchor.key,
            canonicalItemId: anchor.saved.itemId,
            revision: anchor.saved.revision
          })
          expected.add(checked)
        }
      }
      const index = batches.pushGroup(entries, anchors)

      helperEnds[index] = registrations.length
      if (entries.length) {
        turnIds.push(turnId)
      }
      resetTurn()
    },
    async finish(expectedCursor?: AgentJournalCursor, assertCurrent?: () => void) {
      if (!batches.size && !registrations.length) {
        return null
      }
      const plans = await batches.finish('codex-history-import', [
        input.epoch,
        input.threadId,
        turnIds
      ])
      return plans.map((plan, index) => ({
        ...plan,
        ...(index ? { followPreviousCommit: true as const } : { expectedCursor }),
        // A batch may commit after the catch-up deadline, or before a later batch loses its cursor.
        onCommitted: () => {
          try {
            assertCurrent?.()
          } catch {
            return
          }
          const end = helperEnds[index] ?? 0
          for (let i = helperEnds[index - 1] ?? 0; i < end; i++) {
            const [id, label] = registrations[i]!
            input.subagentExecutions?.register(id, label)
          }
        }
      }))
    },
    clear() {
      resetTurn()
      expected.clear()
    }
  }
}
