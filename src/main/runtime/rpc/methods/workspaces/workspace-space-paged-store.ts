import { randomUUID } from 'node:crypto'
import { sliceWorkspaceSpaceAnalysisPage } from '../../../../../shared/workspace-disk-space/workspace-space-analysis-page'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalysisPage
} from '../../../../../shared/workspace-disk-space/workspace-space-types'

export type PagedWorkspaceSpaceRepresentation = 'live' | 'cached'

const PAGED_ANALYSIS_TTL_MS = 2 * 60_000
const MAX_PAGED_ANALYSES_PER_RUNTIME = 16

type PagedAnalysisEntry = {
  key: string
  analysis: WorkspaceSpaceAnalysis
  /** Maps each active consumer's analysisId to its independent sliding expiry timestamp. */
  consumers: Map<string, number>
}

type PagedAnalysisRuntimeStore = {
  /** Insertion order is LRU order; touched entries move to the back. */
  byKey: Map<string, PagedAnalysisEntry>
  byConsumerId: Map<string, PagedAnalysisEntry>
  expiryTimer: ReturnType<typeof setTimeout> | null
}

const pagedAnalysesByRuntime = new WeakMap<object, PagedAnalysisRuntimeStore>()

function pagedAnalysisKey(
  representation: PagedWorkspaceSpaceRepresentation,
  analysis: WorkspaceSpaceAnalysis
): string {
  // Separate live vs persisted (stripped topLevelItems); snapshots at a scannedAt only shrink on prune.
  return `${representation}:${analysis.scannedAt}:${analysis.repos.length}:${analysis.worktrees.length}:${analysis.totalSizeBytes}`
}

function removePagedEntry(store: PagedAnalysisRuntimeStore, entry: PagedAnalysisEntry): void {
  store.byKey.delete(entry.key)
  for (const id of entry.consumers.keys()) {
    store.byConsumerId.delete(id)
  }
  entry.consumers.clear()
}

function removeConsumer(
  store: PagedAnalysisRuntimeStore,
  entry: PagedAnalysisEntry,
  consumerId: string
): void {
  store.byConsumerId.delete(consumerId)
  entry.consumers.delete(consumerId)
  if (entry.consumers.size === 0) {
    store.byKey.delete(entry.key)
  }
}

function sweepExpiredConsumers(store: PagedAnalysisRuntimeStore, now: number): void {
  for (const entry of store.byKey.values()) {
    for (const [id, expiresAt] of entry.consumers) {
      if (expiresAt <= now) {
        removeConsumer(store, entry, id)
      }
    }
  }
}

function scheduleNextExpirySweep(store: PagedAnalysisRuntimeStore, now: number): void {
  if (store.expiryTimer !== null) {
    clearTimeout(store.expiryTimer)
    store.expiryTimer = null
  }
  let earliestExpiry = Number.POSITIVE_INFINITY
  for (const entry of store.byKey.values()) {
    for (const expiresAt of entry.consumers.values()) {
      if (expiresAt < earliestExpiry) {
        earliestExpiry = expiresAt
      }
    }
  }
  if (!Number.isFinite(earliestExpiry)) {
    return
  }
  const delayMs = Math.max(0, earliestExpiry - now)
  const timer = setTimeout(() => {
    store.expiryTimer = null
    const firedAt = Date.now()
    sweepExpiredConsumers(store, firedAt)
    scheduleNextExpirySweep(store, firedAt)
  }, delayMs)
  timer.unref?.()
  store.expiryTimer = timer
}

function touchPagedEntry(store: PagedAnalysisRuntimeStore, entry: PagedAnalysisEntry): void {
  store.byKey.delete(entry.key)
  store.byKey.set(entry.key, entry)
}

function pagedAnalysesForRuntime(runtime: object, now = Date.now()): PagedAnalysisRuntimeStore {
  let store = pagedAnalysesByRuntime.get(runtime)
  if (!store) {
    store = { byKey: new Map(), byConsumerId: new Map(), expiryTimer: null }
    pagedAnalysesByRuntime.set(runtime, store)
  }
  sweepExpiredConsumers(store, now)
  return store
}

export function storePagedWorkspaceSpaceAnalysis(
  runtime: object,
  analysis: WorkspaceSpaceAnalysis,
  representation: PagedWorkspaceSpaceRepresentation,
  analysisId = randomUUID()
): string {
  const now = Date.now()
  const store = pagedAnalysesForRuntime(runtime, now)
  const key = pagedAnalysisKey(representation, analysis)
  let entry = store.byKey.get(key)
  if (!entry) {
    while (store.byKey.size >= MAX_PAGED_ANALYSES_PER_RUNTIME) {
      const oldest = store.byKey.values().next().value
      if (!oldest) {
        break
      }
      removePagedEntry(store, oldest)
    }
    entry = { key, analysis, consumers: new Map() }
    store.byKey.set(key, entry)
  } else {
    touchPagedEntry(store, entry)
  }
  entry.consumers.set(analysisId, now + PAGED_ANALYSIS_TTL_MS)
  store.byConsumerId.set(analysisId, entry)
  scheduleNextExpirySweep(store, now)
  return analysisId
}

export function readPagedWorkspaceSpaceAnalysisPage(
  runtime: object,
  analysisId: string,
  repoOffset = 0,
  worktreeOffset = 0
): WorkspaceSpaceAnalysisPage {
  const now = Date.now()
  const store = pagedAnalysesForRuntime(runtime, now)
  const entry = store.byConsumerId.get(analysisId)
  if (!entry) {
    scheduleNextExpirySweep(store, now)
    throw new Error('Workspace space analysis page expired')
  }
  const page = sliceWorkspaceSpaceAnalysisPage(entry.analysis, {
    analysisId,
    repoOffset,
    worktreeOffset
  })
  if (page.done) {
    removeConsumer(store, entry, analysisId)
  } else {
    entry.consumers.set(analysisId, now + PAGED_ANALYSIS_TTL_MS)
    touchPagedEntry(store, entry)
  }
  scheduleNextExpirySweep(store, now)
  return page
}
