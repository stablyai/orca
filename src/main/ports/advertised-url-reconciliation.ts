import {
  cacheKey,
  observedListenersByPort,
  scanStateChanged,
  shouldReplace,
  worktreeIdFromCacheKey,
  type CacheKey,
  type ListenerScanState
} from './advertised-url-parsing'
import type {
  AdvertisedUrl,
  AdvertisedUrlChangeEvent,
  AdvertisedUrlListenerObservation
} from './advertised-url-watcher'

export function shouldEvictAdvertisedUrlAfterScan(args: {
  key: CacheKey
  entry: AdvertisedUrl
  current: ListenerScanState
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
}): boolean {
  const baseline = args.validationBaselines.get(args.key)
  if (args.current.kind === 'absent') {
    if (
      args.entry.validatedListenerPid === undefined &&
      baseline?.kind !== 'present' &&
      args.startupAbsentAllowances.delete(args.key)
    ) {
      return false
    }
    return true
  }
  if (
    args.entry.validatedListenerPid !== undefined &&
    args.current.pid !== undefined &&
    args.entry.validatedListenerPid !== args.current.pid
  ) {
    return true
  }
  if (baseline?.kind === 'absent') {
    args.startupAbsentAllowances.delete(args.key)
    return false
  }
  return (
    args.entry.validatedListenerPid === undefined &&
    baseline !== undefined &&
    scanStateChanged(baseline, args.current)
  )
}

export function lookupBestAdvertisedUrl(args: {
  worktreeIds: readonly string[]
  port: number
  currentListenerPid?: number
  cache: Map<CacheKey, AdvertisedUrl>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
  onEvict: (worktreeId: string) => void
}): AdvertisedUrl | undefined {
  let best: { worktreeId: string; entry: AdvertisedUrl } | undefined
  for (const worktreeId of args.worktreeIds) {
    const key = cacheKey(worktreeId, args.port)
    const candidate = args.cache.get(key)
    if (!candidate) {
      continue
    }
    if (
      args.currentListenerPid !== undefined &&
      candidate.validatedListenerPid !== undefined &&
      candidate.validatedListenerPid !== args.currentListenerPid
    ) {
      args.cache.delete(key)
      args.validationBaselines.delete(key)
      args.startupAbsentAllowances.delete(key)
      args.onEvict(worktreeId)
      continue
    }
    if (!best || shouldReplace(best.entry, candidate)) {
      best = { worktreeId, entry: candidate }
    }
  }
  if (
    best &&
    args.currentListenerPid !== undefined &&
    best.entry.validatedListenerPid === undefined
  ) {
    best.entry.validatedListenerPid = args.currentListenerPid
    args.validationBaselines.delete(cacheKey(best.worktreeId, args.port))
    args.startupAbsentAllowances.delete(cacheKey(best.worktreeId, args.port))
  }
  return best?.entry
}

type AdvertisedUrlReconciliationState = {
  cache: Map<CacheKey, AdvertisedUrl>
  scanSnapshots: Map<string, Map<number, number | undefined>>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
  maxScanSnapshots: number
  emitChange: (event: AdvertisedUrlChangeEvent) => void
}

function applyObservedReconciliation(
  state: AdvertisedUrlReconciliationState,
  observations: ReadonlyMap<string, Map<number, number | undefined>>,
  observedWorktreeIds?: ReadonlySet<string>
): void {
  const { cache, scanSnapshots } = state
  const removedEvents: AdvertisedUrlChangeEvent[] = []
  for (const [key, entry] of cache) {
    const worktreeId = worktreeIdFromCacheKey(key, entry.port)
    const observedByPort = observations.get(worktreeId)
    if (!observedByPort && !observedWorktreeIds?.has(worktreeId)) {
      continue
    }
    const current = observedByPort?.has(entry.port)
      ? ({ kind: 'present', pid: observedByPort.get(entry.port) } as const)
      : ({ kind: 'absent' } as const)
    if (
      shouldEvictAdvertisedUrlAfterScan({
        key,
        entry,
        current,
        validationBaselines: state.validationBaselines,
        startupAbsentAllowances: state.startupAbsentAllowances
      })
    ) {
      cache.delete(key)
      state.validationBaselines.delete(key)
      state.startupAbsentAllowances.delete(key)
      removedEvents.push({ worktreeId, port: entry.port })
    } else if (entry.validatedListenerPid === undefined) {
      state.validationBaselines.set(key, current)
    }
  }
  if (observedWorktreeIds) {
    for (const worktreeId of scanSnapshots.keys()) {
      if (observedWorktreeIds.has(worktreeId) && !observations.has(worktreeId)) {
        scanSnapshots.delete(worktreeId)
      }
    }
  }
  for (const [worktreeId, observedByPort] of observations) {
    scanSnapshots.delete(worktreeId)
    scanSnapshots.set(worktreeId, new Map(observedByPort))
    while (scanSnapshots.size > state.maxScanSnapshots) {
      const oldest = scanSnapshots.keys().next()
      if (oldest.done || oldest.value === worktreeId) {
        break
      }
      scanSnapshots.delete(oldest.value)
    }
  }
  for (const event of removedEvents) {
    state.emitChange(event)
  }
}

export function reconcileObservedAdvertisedUrls(
  args: AdvertisedUrlReconciliationState & {
    observations: ReadonlyMap<string, Map<number, number | undefined>>
  }
): void {
  applyObservedReconciliation(args, args.observations)
}

/** Reconcile using only attributed ports and active cache/snapshot entries, avoiding per-workspace Map churn. */
export function reconcileAttributedAdvertisedUrls(
  args: AdvertisedUrlReconciliationState & {
    worktrees: readonly { id: string }[]
    attributedPorts: readonly {
      port: { port: number; pid?: number }
      owner?: { worktreeId: string }
    }[]
  }
): void {
  if (args.cache.size === 0 && args.scanSnapshots.size === 0 && args.attributedPorts.length === 0) {
    return
  }
  const observationsByWorktree = new Map<string, AdvertisedUrlListenerObservation[]>()
  for (const { port, owner } of args.attributedPorts) {
    if (!owner) {
      continue
    }
    const list = observationsByWorktree.get(owner.worktreeId) ?? []
    list.push({ port: port.port, pid: port.pid })
    observationsByWorktree.set(owner.worktreeId, list)
  }
  const observedMaps = new Map<string, Map<number, number | undefined>>()
  for (const [worktreeId, listeners] of observationsByWorktree) {
    observedMaps.set(worktreeId, observedListenersByPort(listeners))
  }
  const worktreeIdSet =
    args.cache.size > 0 || args.scanSnapshots.size > 0
      ? new Set(args.worktrees.map((worktree) => worktree.id))
      : undefined
  applyObservedReconciliation(args, observedMaps, worktreeIdSet)
}
