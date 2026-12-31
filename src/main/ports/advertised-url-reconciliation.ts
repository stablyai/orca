import {
  cacheKey,
  mayBeWebsite,
  scanStateChanged,
  shouldReplace,
  worktreeIdFromCacheKey,
  type CacheKey,
  type ListenerScanState
} from './advertised-url-parsing'
import {
  mayHavePrintedPendingReprint,
  type CachedAdvertisedUrl
} from './advertised-url-cache-update'
import type {
  AdvertisedUrl,
  AdvertisedUrlChangeEvent,
  AdvertisedUrlListenerObservation
} from './advertised-url-watcher'

const MAX_ADVERTISED_URL_SCAN_SNAPSHOTS = 512

export type AdvertisedUrlScanSnapshot = {
  source: 'local' | 'ssh'
  listeners: Map<number, number | undefined>
}

export function listenerScanState(
  listeners: ReadonlyMap<number, number | undefined>,
  port: number
): ListenerScanState {
  return listeners.has(port) ? { kind: 'present', pid: listeners.get(port) } : { kind: 'absent' }
}

export function pruneOrphanedLocalSnapshots(
  snapshots: Map<string, AdvertisedUrlScanSnapshot>,
  observations: ReadonlyMap<string, unknown>,
  isCurrent?: (worktreeId: string) => boolean
): void {
  for (const [id, snapshot] of snapshots) {
    if (snapshot.source === 'local' && !observations.has(id) && (!isCurrent || isCurrent(id))) {
      snapshots.delete(id)
    }
  }
}

export function updateAdvertisedUrlScanSnapshots(
  scanSnapshots: Map<string, AdvertisedUrlScanSnapshot>,
  source: AdvertisedUrlScanSnapshot['source'],
  observations: ReadonlyMap<string, Map<number, number | undefined>>
): void {
  for (const [worktreeId, observedByPort] of observations) {
    scanSnapshots.delete(worktreeId)
    if (observedByPort.size === 0) {
      continue
    }
    scanSnapshots.set(worktreeId, { source, listeners: new Map(observedByPort) })
    while (scanSnapshots.size > MAX_ADVERTISED_URL_SCAN_SNAPSHOTS) {
      const oldest = scanSnapshots.keys().next()
      if (oldest.done || oldest.value === worktreeId) {
        break
      }
      scanSnapshots.delete(oldest.value)
    }
  }
}

export function collectTrackedAdvertisedUrlWorktreeIds(
  cache: ReadonlyMap<CacheKey, AdvertisedUrl>,
  scanSnapshots: ReadonlyMap<string, AdvertisedUrlScanSnapshot>
): Set<string> {
  const ids = new Set<string>(scanSnapshots.keys())
  for (const [key, entry] of cache) {
    ids.add(worktreeIdFromCacheKey(key, entry.port))
  }
  return ids
}

function shouldEvictAdvertisedUrlAfterScan(args: {
  key: CacheKey
  entry: CachedAdvertisedUrl
  current: ListenerScanState
  source: AdvertisedUrlScanSnapshot['source']
  listeners: readonly AdvertisedUrlListenerObservation[] | undefined
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
}): boolean {
  const baseline = args.validationBaselines.get(args.key)
  if (args.current.kind === 'absent') {
    if (
      args.source === 'local' &&
      args.entry.pendingReprintAt !== undefined &&
      args.entry.validatedListenerPid !== undefined
    ) {
      // One scan to bind after a reprint; lookup still requires the same PTY while pendingReprintAt stays set.
      args.entry.validatedListenerPid = undefined
      args.startupAbsentAllowances.delete(args.key)
      return false
    }
    if (
      args.entry.validatedListenerPid === undefined &&
      baseline?.kind !== 'present' &&
      args.startupAbsentAllowances.delete(args.key)
    ) {
      return false
    }
    return true
  }
  const { pid } = args.current
  if (
    pid !== undefined &&
    (args.entry.validatedListenerPid !== undefined
      ? args.entry.validatedListenerPid !== pid
      : args.source === 'local' && args.entry.pendingReprintAt !== undefined) &&
    !mayHavePrintedPendingReprint(
      args.entry,
      args.listeners?.find((listener) => listener.port === args.entry.port && listener.pid === pid)
    )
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

/** Returns the evictions to announce. */
export function evictAdvertisedUrlsAfterScan(args: {
  source: AdvertisedUrlScanSnapshot['source']
  observations: ReadonlyMap<string, ReadonlyMap<number, number | undefined>>
  listenersByWorktree?: ReadonlyMap<string, readonly AdvertisedUrlListenerObservation[]>
  cache: Map<CacheKey, CachedAdvertisedUrl>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
}): AdvertisedUrlChangeEvent[] {
  const { cache, validationBaselines, startupAbsentAllowances } = args
  const removedEvents: AdvertisedUrlChangeEvent[] = []
  for (const [key, entry] of cache) {
    const worktreeId = worktreeIdFromCacheKey(key, entry.port)
    const observedByPort = args.observations.get(worktreeId)
    if (!observedByPort) {
      continue
    }
    const current = listenerScanState(observedByPort, entry.port)
    if (
      shouldEvictAdvertisedUrlAfterScan({
        key,
        entry,
        current,
        source: args.source,
        listeners: args.listenersByWorktree?.get(worktreeId),
        validationBaselines,
        startupAbsentAllowances
      })
    ) {
      const hadListener =
        entry.validatedListenerPid !== undefined || validationBaselines.get(key)?.kind === 'present'
      cache.delete(key)
      validationBaselines.delete(key)
      startupAbsentAllowances.delete(key)
      // A website link that never had a local listener was on no row; announcing it only forces a rescan.
      if (args.source === 'ssh' || hadListener || !mayBeWebsite(entry)) {
        removedEvents.push({ worktreeId, port: entry.port })
      }
    } else if (entry.validatedListenerPid === undefined) {
      validationBaselines.set(key, current)
    }
  }
  return removedEvents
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
