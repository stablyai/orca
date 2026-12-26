import { trackHelperCommands } from './codex-history-workspace'
import { codexHistoryTooLarge } from './codex-history-import-limit'
import type { AgentJournalCursor as Cursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { createCodexHistoryImportPlan } from './codex-history-import-plan'
import * as batch from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batch'
import { createHistoryCatchUpBatches } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import { codexHelperSettlement } from './codex-history-helper-view'
import type { HistoryAnchor } from './codex-history-source-facts'

type Item = Extract<batch.HistoryCatchUpBatchEntry['mutation'], { kind: 'item' }>
type Warn = (reason: string, error: unknown) => void
type PlanInput = Parameters<typeof createCodexHistoryImportPlan>[0]
export function createCodexHistoryTurnBatch(input: PlanInput, adopt: Map<string, string>) {
  const registrations: [string, string | null][] = []
  const helperEnds: number[] = []
  const turnIds: string[] = []
  const recovered: string[] = []
  const batches = createHistoryCatchUpBatches(() => {}, input.helper && 'latest')
  const expected = new Set<string>()
  const writes = new Set<string>()
  let group = new batch.HistoryCatchUpGroup()
  function resetTurn() {
    writes.clear()
    group = new batch.HistoryCatchUpGroup()
  }
  const pending = input.helper && new Set<string>()
  const commands = input.helper && trackHelperCommands(input.helper, input.reads)
  let repeated = false
  const result = {
    register: (id: string, label: string | null) => registrations.push([id, label]),
    append(key: string, mutation: Item, saved: HistoryAnchor['saved'] | null, command: boolean) {
      if (saved) {
        const { itemId, revision } = saved
        input.helper?.runningTools?.delete(itemId)
        group.append({ mutation, expected: { canonicalItemId: itemId, revision } })
        expected.add(JSON.stringify([key, itemId, revision]))
      } else {
        commands?.add(key, mutation, command)
        group.append({ mutation })
      }
      repeated ||= !!pending?.has(key)
      pending?.add(key)
      writes.add(key)
    },
    completeTurn(turnId: string, dependencies: ReadonlyMap<string, HistoryAnchor>) {
      for (const [checked, { key, saved }] of dependencies) {
        if (!writes.has(key) && !expected.has(checked)) {
          group.expectItem(key, { canonicalItemId: saved.itemId, revision: saved.revision })
          expected.add(checked)
        }
      }
      const index = batches.pushGroup(group)
      if (index === 1 && helperEnds.length === 1) {
        input.onSplit?.()
      }
      helperEnds[index] = registrations.length
      if (input.helper?.snapshots?.has(turnId)) {
        recovered.push(encodeURIComponent(turnId))
      }
      if (writes.size) {
        turnIds.push(turnId)
      }
      resetTurn()
    },
    finishCompleted(error: unknown, cursor: Cursor, warn: Warn, assertCurrent?: () => void) {
      if (!batches.size || !codexHistoryTooLarge(error)) {
        throw error
      }
      warn('partial-import', error)
      return result.finish(cursor, assertCurrent)
    },
    async finish(cursor?: Cursor, assertCurrent?: () => void, settled?: boolean) {
      commands?.validate()
      if (repeated && helperEnds.length > 1) {
        throw new Error('ambiguous-helper-identity')
      }
      if (settled === undefined && !batches.size && !registrations.length) {
        return null
      }
      const { threadId, helper } = input
      const queue = helper?.pending?.()
      const plans = await batches.finish(
        helper ? codexHelperSettlement(threadId, 'progress') : 'codex-history-import',
        [input.epoch, threadId, turnIds],
        helper &&
          (helper.partial ??
            `${codexHelperSettlement(threadId, settled ? 'finished' : 'live')}:${recovered.join(',')}`),
        settled !== undefined && !helper?.partial && adopt.size ? [...adopt] : undefined
      )
      // Queue the family before the first write can settle a turn that announced a child.
      if (queue && (queue.children.length || plans.length > 1)) {
        const prefix = codexHelperSettlement(threadId, plans.length > 1 ? 'progress' : 'queue')
        const key = `${prefix}:${helper?.retryAfter ?? 0}`
        plans.unshift(batch.createHistoryCatchUpBatch().finish(key, [queue], undefined, queue))
        helperEnds.unshift(0)
      }
      return plans.map((plan, index) => ({
        ...plan,
        ...(index ? { followPreviousCommit: true as const } : { expectedCursor: cursor }),
        // A batch may commit after the catch-up deadline, or before a later batch loses its cursor.
        onCommitted: () => {
          try {
            assertCurrent?.()
          } catch {
            return
          }
          for (let i = helperEnds[index - 1] ?? 0; i < (helperEnds[index] ?? 0); i++) {
            input.subagentExecutions?.register(...registrations[i]!)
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
