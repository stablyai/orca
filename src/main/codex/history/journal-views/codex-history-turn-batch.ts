import { codexHistoryTooLarge } from './codex-history-import-limit'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { CodexSubagentExecutions } from '../../structured/background-work/codex-subagent-executions'
import {
  createHistoryCatchUpBatch,
  createHistoryCatchUpGroup,
  type HistoryCatchUpBatchEntry
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batch'
import { createHistoryCatchUpBatches } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { codexHelperSettlement } from './codex-history-helper-view'
import type { CodexHistoryHelper } from './codex-history-helper-import'
import type { HistoryAnchor } from './codex-history-source-facts'

export function createCodexHistoryTurnBatch(input: {
  epoch: string
  threadId: string
  onSplit?: () => void
  helper?: CodexHistoryHelper
  subagentExecutions?: CodexSubagentExecutions
}) {
  const registrations: [string, string | null][] = []
  const helperEnds: number[] = []
  const turnIds: string[] = []
  const batches = createHistoryCatchUpBatches(() => {})
  const expected = new Set<string>()
  const dependencies = new Map<string, HistoryAnchor>()
  const writes = new Set<string>()
  const require = ({ key, saved }: HistoryAnchor) =>
    dependencies.set(JSON.stringify([key, saved.itemId, saved.revision]), { key, saved })
  let group = createHistoryCatchUpGroup()

  function resetTurn() {
    dependencies.clear()
    writes.clear()
    group = createHistoryCatchUpGroup()
  }
  const result = {
    register(id: string, label: string | null) {
      registrations.push([id, label])
    },
    require,
    append(
      key: string,
      mutation: HistoryCatchUpBatchEntry['mutation'],
      saved: HistoryAnchor['saved'] | null
    ) {
      if (saved) {
        group.append({
          mutation,
          expected: { canonicalItemId: saved.itemId, revision: saved.revision }
        })
        expected.add(JSON.stringify([key, saved.itemId, saved.revision]))
      } else {
        group.append({ mutation })
      }
      writes.add(key)
    },
    completeTurn(turnId: string) {
      for (const [checked, anchor] of dependencies) {
        if (!writes.has(anchor.key) && !expected.has(checked)) {
          group.append({
            key: anchor.key,
            canonicalItemId: anchor.saved.itemId,
            revision: anchor.saved.revision
          })
          expected.add(checked)
        }
      }
      const index = batches.pushResumableGroup(group)
      if (index === 1 && helperEnds.length === 1) {
        input.onSplit?.()
      }
      helperEnds[index] = registrations.length
      if (writes.size) {
        turnIds.push(turnId)
      }
      resetTurn()
    },
    finishCompleted(
      error: unknown,
      expectedCursor: AgentJournalCursor,
      warn: (reason: string, error: unknown) => void,
      assertCurrent?: () => void
    ) {
      if (!batches.size || !codexHistoryTooLarge(error)) {
        throw error
      }
      warn('partial-import', error)
      return result.finish(expectedCursor, assertCurrent)
    },
    async finish(
      expectedCursor?: AgentJournalCursor,
      assertCurrent?: () => void,
      helperSettled?: boolean
    ) {
      if (helperSettled === undefined && !batches.size && !registrations.length) {
        return null
      }
      const plans = await batches.finish(
        helperSettled === undefined
          ? 'codex-history-import'
          : codexHelperSettlement(input.threadId, 'progress'),
        [input.epoch, input.threadId, turnIds],
        helperSettled === undefined
          ? undefined
          : codexHelperSettlement(input.threadId, helperSettled ? 'finished' : 'live')
      )
      // Queue the family before the first write can settle a turn that announced a child.
      const queue = input.helper?.pending?.()
      if (queue && (queue.children.length || plans.length > 1)) {
        const key = codexHelperSettlement(input.threadId, plans.length > 1 ? 'progress' : 'queue')
        plans.unshift(createHistoryCatchUpBatch().finish(key, [queue], queue))
        helperEnds.unshift(0)
      }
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
          for (let i = helperEnds[index - 1] ?? 0; i < (helperEnds[index] ?? 0); i++) {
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
  return result
}
