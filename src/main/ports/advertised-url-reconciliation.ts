import {
  cacheKey,
  dedupeChangeEvents,
  isUnspecifiedHost,
  mayBeWebsite,
  scanStateChanged,
  shouldReplace,
  worktreeIdFromCacheKey,
  type ListenerScanState,
  type ObservedListeners
} from './advertised-url-parsing'
import {
  mayHavePrintedPendingReprint,
  type AdvertisedUrlCache,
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
  listeners: ObservedListeners
}

export function listenerScanState(listeners: ObservedListeners, port: number): ListenerScanState {
  return listeners.get(port) ?? { kind: 'absent' }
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
  observations: ReadonlyMap<string, ObservedListeners>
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
  cache: AdvertisedUrlCache,
  scanSnapshots: ReadonlyMap<string, AdvertisedUrlScanSnapshot>
): Set<string> {
  const ids = new Set<string>(scanSnapshots.keys())
  for (const [key, entry] of cache.entries()) {
    ids.add(worktreeIdFromCacheKey(key, entry.port))
  }
  return ids
}

export function shouldEvictAdvertisedUrl(args: {
  entry: CachedAdvertisedUrl
  current: ListenerScanState
  source: AdvertisedUrlScanSnapshot['source']
  listeners?: readonly AdvertisedUrlListenerObservation[]
  listener?: Pick<AdvertisedUrlListenerObservation, 'host' | 'terminalPtyId' | 'creationTimeMs'>
}): boolean {
  const { entry } = args
  if (args.current.kind === 'absent') {
    if (
      args.source === 'local' &&
      entry.pendingReprintAt !== undefined &&
      entry.validatedListenerPid !== undefined
    ) {
      // One scan to bind after a reprint; lookup still requires the same PTY while pendingReprintAt stays set.
      entry.validatedListenerPid = undefined
      entry.allowStartupAbsence = false
      return false
    }
    if (
      entry.validatedListenerPid === undefined &&
      entry.baseline?.kind !== 'present' &&
      entry.allowStartupAbsence
    ) {
      entry.allowStartupAbsence = false
      return false
    }
    return true
  }
  const { pid } = args.current
  const checkReprint =
    pid !== undefined &&
    (entry.validatedListenerPid !== undefined
      ? entry.validatedListenerPid !== pid
      : args.source === 'local' && entry.pendingReprintAt !== undefined)
  const prior = entry.baseline?.kind === 'present' ? entry.baseline : undefined
  const differentPid =
    entry.validatedListenerPid === undefined &&
    prior !== undefined &&
    scanStateChanged(prior, args.current)
  if (!checkReprint && !differentPid && !entry.laterBanner) {
    entry.allowStartupAbsence = false
    return false
  }
  const owner =
    args.listener ??
    args.listeners?.find((listener) => listener.port === entry.port && listener.pid === pid)
  if (checkReprint) {
    return !mayHavePrintedPendingReprint(entry, owner)
  }
  // A lookup can see an independent bind address. A full scan with one new PID saw the old one go.
  const changedPid = differentPid && !separateListenerAddress(prior?.host, args.listener?.host)
  if (
    entry.laterBanner &&
    owner?.terminalPtyId === entry.ptyId &&
    owner.creationTimeMs !== undefined
  ) {
    if (
      changedPid &&
      entry.lastSeenAt < owner.creationTimeMs &&
      owner.creationTimeMs <= entry.laterBanner.lastSeenAt
    ) {
      Object.assign(entry, entry.laterBanner)
    }
    entry.laterBanner = undefined
  }
  if (!changedPid) {
    return false
  }
  // A server can print its first banner while the last scan still names its predecessor.
  return (
    owner?.terminalPtyId !== entry.ptyId ||
    owner.creationTimeMs === undefined ||
    owner.creationTimeMs > entry.lastSeenAt
  )
}

function separateListenerAddress(
  previous: string | undefined,
  current: string | undefined
): boolean {
  if (!previous || !current || previous === current) {
    return false
  }
  // A wildcard can replace a specific bind on the same address family.
  return (
    previous.includes(':') !== current.includes(':') ||
    (!isUnspecifiedHost(previous) && !isUnspecifiedHost(current))
  )
}

function baselineAfterScan(
  entry: CachedAdvertisedUrl,
  current: ListenerScanState,
  listeners: readonly AdvertisedUrlListenerObservation[] | undefined
): CachedAdvertisedUrl['baseline'] {
  const prior = entry.baseline
  if (
    current.kind === 'present' &&
    current.pid === undefined &&
    prior?.kind === 'present' &&
    prior.pid !== undefined &&
    prior.host
  ) {
    // Keep the previous PID until lookup can check the replacement's start time at this address.
    const atHost = listeners?.filter((row) => row.port === entry.port && row.host === prior.host)
    if (
      atHost?.length === 1 &&
      (atHost[0].pid === prior.pid || atHost[0].terminalPtyId === entry.ptyId)
    ) {
      return prior
    }
  }
  return current
}

/** Returns the evictions to announce. */
export function evictAdvertisedUrlsAfterScan(args: {
  source: AdvertisedUrlScanSnapshot['source']
  observations: ReadonlyMap<string, ObservedListeners>
  listenersByWorktree?: ReadonlyMap<string, readonly AdvertisedUrlListenerObservation[]>
  cache: AdvertisedUrlCache
}): AdvertisedUrlChangeEvent[] {
  const { cache } = args
  const removedEvents: AdvertisedUrlChangeEvent[] = []
  for (const [key, entry] of cache.entries()) {
    const worktreeId = worktreeIdFromCacheKey(key, entry.port)
    const observedByPort = args.observations.get(worktreeId)
    if (!observedByPort) {
      continue
    }
    const current = listenerScanState(observedByPort, entry.port)
    if (current.kind === 'absent') {
      // A reprint can survive one empty scan, but the old listener cannot.
      cache.forgetListener(key)
    }
    if (
      shouldEvictAdvertisedUrl({
        entry,
        current,
        source: args.source,
        listeners: args.listenersByWorktree?.get(worktreeId)
      })
    ) {
      const hadListener =
        entry.validatedListenerPid !== undefined || entry.baseline?.kind === 'present'
      cache.delete(key, entry)
      // A website link that never had a local listener was on no row; announcing it only forces a rescan.
      if (args.source === 'ssh' || hadListener || !mayBeWebsite(entry)) {
        removedEvents.push({ worktreeId, port: entry.port })
      }
    } else if (entry.validatedListenerPid === undefined) {
      entry.baseline = baselineAfterScan(entry, current, args.listenersByWorktree?.get(worktreeId))
    }
  }
  return dedupeChangeEvents(removedEvents)
}

export function lookupBestAdvertisedUrl(args: {
  worktreeIds: readonly string[]
  port: number
  currentListenerPid?: number
  cache: AdvertisedUrlCache
  onEvict: (worktreeId: string) => void
}): AdvertisedUrl | undefined {
  let best: CachedAdvertisedUrl | undefined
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
      args.cache.delete(key, candidate)
      args.onEvict(worktreeId)
      continue
    }
    if (!best || shouldReplace(best, candidate)) {
      best = candidate
    }
  }
  if (best && args.currentListenerPid !== undefined && best.validatedListenerPid === undefined) {
    best.validatedListenerPid = args.currentListenerPid
    best.baseline = undefined
    best.allowStartupAbsence = false
  }
  return best
}
