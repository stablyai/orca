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

export function reconcileObservedAdvertisedUrls(args: {
  observations: ReadonlyMap<string, Map<number, number | undefined>>
  cache: Map<CacheKey, AdvertisedUrl>
  scanSnapshots: Map<string, Map<number, number | undefined>>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
  maxScanSnapshots: number
  emitChange: (event: AdvertisedUrlChangeEvent) => void
}): void {
  const { observations, cache, scanSnapshots } = args
  const removedEvents: AdvertisedUrlChangeEvent[] = []

  for (const [key, entry] of cache) {
    const worktreeId = worktreeIdFromCacheKey(key, entry.port)
    const observedByPort = observations.get(worktreeId)
    if (!observedByPort) {
      continue
    }
    const current = observedByPort.has(entry.port)
      ? ({ kind: 'present', pid: observedByPort.get(entry.port) } as const)
      : ({ kind: 'absent' } as const)

    if (
      shouldEvictAdvertisedUrlAfterScan({
        key,
        entry,
        current,
        validationBaselines: args.validationBaselines,
        startupAbsentAllowances: args.startupAbsentAllowances
      })
    ) {
      cache.delete(key)
      args.validationBaselines.delete(key)
      args.startupAbsentAllowances.delete(key)
      removedEvents.push({ worktreeId, port: entry.port })
    } else if (entry.validatedListenerPid === undefined) {
      args.validationBaselines.set(key, current)
    }
  }

  for (const [worktreeId, observedByPort] of observations) {
    scanSnapshots.delete(worktreeId)
    scanSnapshots.set(worktreeId, new Map(observedByPort))
    while (scanSnapshots.size > args.maxScanSnapshots) {
      const oldest = scanSnapshots.keys().next()
      if (oldest.done || oldest.value === worktreeId) {
        break
      }
      scanSnapshots.delete(oldest.value)
    }
  }
  for (const event of removedEvents) {
    args.emitChange(event)
  }
}

/** Reconcile using only attributed ports and active cache/snapshot entries, avoiding per-workspace Map churn. */
export function reconcileAttributedAdvertisedUrls(args: {
  worktrees: readonly { id: string }[]
  attributedPorts: readonly {
    port: { port: number; pid?: number }
    owner?: { worktreeId: string }
  }[]
  cache: Map<CacheKey, AdvertisedUrl>
  scanSnapshots: Map<string, Map<number, number | undefined>>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
  maxScanSnapshots: number
  emitChange: (event: AdvertisedUrlChangeEvent) => void
}): void {
  const { cache, scanSnapshots, attributedPorts } = args
  if (cache.size === 0 && scanSnapshots.size === 0 && attributedPorts.length === 0) {
    return
  }
  const observationsByWorktree = new Map<string, AdvertisedUrlListenerObservation[]>()
  for (const { port, owner } of attributedPorts) {
    if (!owner) {
      continue
    }
    let list = observationsByWorktree.get(owner.worktreeId)
    if (!list) {
      list = []
      observationsByWorktree.set(owner.worktreeId, list)
    }
    list.push({ port: port.port, pid: port.pid })
  }

  const worktreeIdSet =
    cache.size > 0 || scanSnapshots.size > 0
      ? new Set(args.worktrees.map((worktree) => worktree.id))
      : null
  const observedMaps = new Map<string, Map<number, number | undefined>>()
  for (const [worktreeId, listeners] of observationsByWorktree) {
    observedMaps.set(worktreeId, observedListenersByPort(listeners))
  }

  const removedEvents: AdvertisedUrlChangeEvent[] = []
  for (const [key, entry] of cache) {
    const worktreeId = worktreeIdFromCacheKey(key, entry.port)
    if (!worktreeIdSet?.has(worktreeId)) {
      continue
    }
    const observedByPort = observedMaps.get(worktreeId)
    const current = observedByPort?.has(entry.port)
      ? ({ kind: 'present', pid: observedByPort.get(entry.port) } as const)
      : ({ kind: 'absent' } as const)

    if (
      shouldEvictAdvertisedUrlAfterScan({
        key,
        entry,
        current,
        validationBaselines: args.validationBaselines,
        startupAbsentAllowances: args.startupAbsentAllowances
      })
    ) {
      cache.delete(key)
      args.validationBaselines.delete(key)
      args.startupAbsentAllowances.delete(key)
      removedEvents.push({ worktreeId, port: entry.port })
    } else if (entry.validatedListenerPid === undefined) {
      args.validationBaselines.set(key, current)
    }
  }

  if (worktreeIdSet) {
    for (const worktreeId of scanSnapshots.keys()) {
      if (worktreeIdSet.has(worktreeId) && !observedMaps.has(worktreeId)) {
        scanSnapshots.delete(worktreeId)
      }
    }
  }
  for (const [worktreeId, observedByPort] of observedMaps) {
    scanSnapshots.delete(worktreeId)
    scanSnapshots.set(worktreeId, new Map(observedByPort))
    while (scanSnapshots.size > args.maxScanSnapshots) {
      const oldest = scanSnapshots.keys().next()
      if (oldest.done || oldest.value === worktreeId) {
        break
      }
      scanSnapshots.delete(oldest.value)
    }
  }
  for (const event of removedEvents) {
    args.emitChange(event)
  }
}
