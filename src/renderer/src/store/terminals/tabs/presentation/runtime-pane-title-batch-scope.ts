import type { TerminalTabTitleUpdate } from './terminal-tab-title-batch'

type FlushTabTitles = (updates: readonly TerminalTabTitleUpdate[]) => void

type PendingStoreBatch = {
  flush: FlushTabTitles
  updates: TerminalTabTitleUpdate[]
  indexByPaneKey: Map<string, number>
}

let activeBatchDepth = 0
const pendingByStore = new Map<FlushTabTitles, PendingStoreBatch>()

export function isBatchingRuntimePaneTitleWrites(): boolean {
  return activeBatchDepth > 0
}

export function enqueueBatchedRuntimePaneTitleWrite(
  flush: FlushTabTitles,
  update: TerminalTabTitleUpdate
): void {
  let batch = pendingByStore.get(flush)
  if (!batch) {
    batch = { flush, updates: [], indexByPaneKey: new Map() }
    pendingByStore.set(flush, batch)
  }
  const paneKey = `${update.tabId}\0${update.paneId ?? ''}`
  const existingIndex = batch.indexByPaneKey.get(paneKey)
  if (existingIndex !== undefined) {
    const existing = batch.updates[existingIndex]
    if (
      existing &&
      existing.alsoTabTitle === update.alsoTabTitle &&
      existing.syncRuntimeGraph === update.syncRuntimeGraph
    ) {
      batch.updates[existingIndex] = update
      return
    }
  }
  batch.indexByPaneKey.set(paneKey, batch.updates.length)
  batch.updates.push(update)
}

export function flushBatchedRuntimePaneTitleWrites(): void {
  if (pendingByStore.size === 0) {
    return
  }
  // Drain before flushing so re-entrant store subscribers enqueue into a fresh batch.
  const batches = Array.from(pendingByStore.values())
  pendingByStore.clear()
  for (const batch of batches) {
    if (batch.updates.length > 0) {
      batch.flush(batch.updates)
    }
  }
}

export function runWithBatchedRuntimePaneTitleWrites<T>(fn: () => T): T {
  activeBatchDepth += 1
  try {
    return fn()
  } finally {
    activeBatchDepth -= 1
    if (activeBatchDepth === 0) {
      flushBatchedRuntimePaneTitleWrites()
    }
  }
}
