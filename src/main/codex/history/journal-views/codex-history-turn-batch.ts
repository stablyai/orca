import {
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type ExpectedHistoryItem,
  type HistoryCatchUpBatchEntry
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  createHistoryCatchUpBatches,
  HISTORY_CATCH_UP_MAX_IMPORT_ROWS
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up-batches'
import type { HistoryAnchor } from './codex-history-source-facts'

export function createCodexHistoryTurnBatch() {
  const batches = createHistoryCatchUpBatches(() => {})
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
    get size() {
      return batches.size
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
    completeTurn() {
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
      if (batches.size + entries.length + anchors.length > HISTORY_CATCH_UP_MAX_IMPORT_ROWS) {
        throw new Error('too-large')
      }
      const index = batches.pushGroup(entries, anchors)

      const changed = entries.length > 0
      resetTurn()
      return { index, changed }
    },
    finish: batches.finish,
    clear() {
      resetTurn()
      expected.clear()
    }
  }
}
