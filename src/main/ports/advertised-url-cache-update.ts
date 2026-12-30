import {
  cacheKey,
  classifyHost,
  dedupeChangeEvents,
  formatHostForOrigin,
  isDefaultPort,
  isUnspecifiedHost,
  mayBeWebsite,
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
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'

export type CachedAdvertisedUrl = AdvertisedUrl & {
  baseline?: ListenerScanState & { host?: string }
  allowStartupAbsence?: boolean
  snapshotListenerPid?: number
  reprintListenerPid?: number
  pendingReprintAt?: number
  laterBanner?: CachedAdvertisedUrl
}

type LiveListener = { kind: 'present'; pid: number; host?: string; ptyId?: string }

// A partial lookup can see a listener before the next snapshot includes the port.
// Keep an existing listener baseline so a later PID change still needs validation.
function rememberFirstListener(
  entry: CachedAdvertisedUrl,
  listener: LiveListener | undefined
): void {
  if (listener && entry.baseline?.kind !== 'present') {
    entry.baseline = listener
    // A partial lookup can validate the reprint's previous server without a snapshot.
    if (entry.reprintListenerPid === listener.pid && entry.ptyId === listener.ptyId) {
      entry.validatedListenerPid = listener.pid
      entry.pendingReprintAt = entry.lastSeenAt
      entry.reprintListenerPid = undefined
    }
  }
}

/**
 * A banner can arrive before we know which terminal started the server. Count each
 * terminal's entry against the cache limit, even when they all mention the same port.
 */
export class AdvertisedUrlCache {
  private readonly ports = new Map<
    CacheKey,
    {
      candidates: Map<string, CachedAdvertisedUrl>
      lastListener?: LiveListener
    }
  >()
  private count = 0

  get size(): number {
    return this.count
  }

  get(key: CacheKey, terminalPtyId?: string): CachedAdvertisedUrl | undefined {
    const candidates = this.ports.get(key)?.candidates
    if (!candidates) {
      return undefined
    }
    if (terminalPtyId !== undefined) {
      return candidates.get(terminalPtyId)
    }
    // Unknown terminal (including SSH): keep the existing host and protocol preference.
    let best: CachedAdvertisedUrl | undefined
    for (const entry of candidates.values()) {
      if (!best || shouldReplace(best, entry)) {
        best = entry
      }
    }
    return best
  }

  forListener(
    key: CacheKey,
    livePid?: number,
    listener?: Pick<AdvertisedUrlListenerObservation, 'host' | 'pid' | 'terminalPtyId'>
  ): CachedAdvertisedUrl | undefined {
    const port = this.ports.get(key)
    if (!port) {
      return undefined
    }
    const pid = livePid ?? listener?.pid
    const previous = port.lastListener
    const ptyId = listener?.terminalPtyId ?? (previous?.pid === pid ? previous?.ptyId : undefined)
    if (livePid !== undefined && (previous?.pid !== livePid || previous.ptyId !== ptyId)) {
      port.lastListener = { kind: 'present', pid: livePid, host: listener?.host, ptyId }
      if (!previous) {
        for (const entry of port.candidates.values()) {
          rememberFirstListener(entry, port.lastListener)
        }
      }
    }
    return this.get(key, ptyId)
  }

  forgetListener(key: CacheKey): void {
    const port = this.ports.get(key)
    if (port) {
      port.lastListener = undefined
    }
  }

  set(key: CacheKey, entry: CachedAdvertisedUrl): void {
    let port = this.ports.get(key)
    if (!port) {
      port = { candidates: new Map() }
      this.ports.set(key, port)
    }
    const best = this.get(key)
    const losesToOtherTerminal =
      best !== undefined && best.ptyId !== entry.ptyId && !shouldReplace(best, entry)
    // Without a known terminal, a winning banner may come from the server that replaces this listener.
    if (port.lastListener?.ptyId !== undefined || losesToOtherTerminal) {
      rememberFirstListener(entry, port.lastListener)
    }
    const { candidates } = port
    // Insertion order breaks ties when several chunks arrive in the same millisecond.
    if (!candidates.delete(entry.ptyId)) {
      this.count++
    }
    candidates.set(entry.ptyId, entry)
  }

  delete(key: CacheKey, entry?: CachedAdvertisedUrl): boolean {
    const candidates = this.ports.get(key)?.candidates
    if (!candidates) {
      return false
    }
    if (entry) {
      if (!candidates.delete(entry.ptyId)) {
        return false
      }
      this.count--
    } else {
      this.count -= candidates.size
    }
    if (!entry || candidates.size === 0) {
      this.ports.delete(key)
    }
    return true
  }

  *entries(): Generator<[CacheKey, CachedAdvertisedUrl]> {
    for (const [key, { candidates }] of this.ports) {
      for (const entry of candidates.values()) {
        yield [key, entry]
      }
    }
  }

  clear(): void {
    this.ports.clear()
    this.count = 0
  }
}

/** A listener created after the reprint cannot be the server that printed it. */
export function mayHavePrintedPendingReprint(
  entry: CachedAdvertisedUrl,
  listener: Pick<AdvertisedUrlListenerObservation, 'terminalPtyId' | 'creationTimeMs'> | undefined
): boolean {
  return (
    entry.pendingReprintAt !== undefined &&
    listener?.terminalPtyId === entry.ptyId &&
    listener.creationTimeMs !== undefined &&
    listener.creationTimeMs <= entry.pendingReprintAt
  )
}

/**
 * Default-port origins announced since their port last had a listener. Website links parse as
 * servers on 80/443, so announcing every repeat would force a port scan per printed link.
 */
export class AnnouncedExternalOrigins {
  private readonly events = new Map<string, AdvertisedUrlChangeEvent>()

  constructor(private readonly maxEntries: number) {}

  /** Returns false when this origin was already announced. */
  announce(worktreeId: string, { origin, port }: AdvertisedUrl): boolean {
    const key = `${cacheKey(worktreeId, port)} ${origin}`
    const repeated = this.events.delete(key)
    this.events.set(key, { worktreeId, port })
    if (this.events.size > this.maxEntries) {
      const [oldest] = this.events.keys()
      this.events.delete(oldest)
    }
    return !repeated
  }

  forgetListening(observations: ReadonlyMap<string, ReadonlyMap<number, unknown>>): void {
    this.forgetWhere(({ worktreeId, port }) => observations.get(worktreeId)?.has(port) === true)
  }

  forgetWorktree(id: string): void {
    this.forgetWhere(({ worktreeId }) => physicalWorkspaceOf(worktreeId) === id)
  }

  clear(): void {
    this.events.clear()
  }

  private forgetWhere(matches: (event: AdvertisedUrlChangeEvent) => boolean): void {
    for (const [key, event] of this.events) {
      if (matches(event)) {
        this.events.delete(key)
      }
    }
  }
}

function advertisedUrlCandidate(args: {
  url: URL
  ptyId: string
  timestamp: number
  currentScanState: ListenerScanState | undefined
}): CachedAdvertisedUrl | undefined {
  const protocol = args.url.protocol === 'https:' ? 'https' : 'http'
  const port = args.url.port ? Number(args.url.port) : protocol === 'https' ? 443 : 80
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return undefined
  }
  const hostname = args.url.hostname
  if (isUnspecifiedHost(hostname)) {
    return undefined
  }
  return {
    origin: `${protocol}://${formatHostForOrigin(args.url)}${isDefaultPort(protocol, port) ? '' : `:${port}`}`,
    host: hostname,
    hostKind: classifyHost(hostname),
    protocol,
    port,
    ptyId: args.ptyId,
    lastSeenAt: args.timestamp,
    baseline: args.currentScanState,
    allowStartupAbsence: args.currentScanState?.kind !== 'present',
    snapshotListenerPid:
      args.currentScanState?.kind === 'present' ? args.currentScanState.pid : undefined
  }
}

export function considerAdvertisedUrl(args: {
  url: URL
  ptyId: string
  worktreeId: string
  timestamp: number
  cache: AdvertisedUrlCache
  local: boolean
  announcedExternalOrigins: AnnouncedExternalOrigins
  currentScanState: ListenerScanState | undefined
  maxCacheEntries: number
}): AdvertisedUrlChangeEvent[] {
  const candidate = advertisedUrlCandidate(args)
  if (!candidate) {
    return []
  }
  const { port } = candidate
  const key = cacheKey(args.worktreeId, port)
  const cached = args.cache.get(key, args.local ? args.ptyId : undefined)
  // An empty scan ended the reprinted server, so the next banner starts over.
  const existing =
    cached?.pendingReprintAt !== undefined && cached.validatedListenerPid === undefined
      ? undefined
      : cached
  const reprint = existing?.ptyId === candidate.ptyId && existing.origin === candidate.origin
  if (existing && !reprint && !shouldReplace(existing, candidate)) {
    // A new server may print both Local and Network before the next scan. Keep
    // one alternative in case the preferred banner predates that process.
    if (!args.local) {
      existing.lastSeenAt = args.timestamp
    } else if (
      existing.validatedListenerPid === undefined &&
      (!existing.laterBanner || shouldReplace(existing.laterBanner, candidate))
    ) {
      existing.laterBanner = candidate
    }
    return []
  }

  const previous = reprint ? args.cache.get(key) : undefined
  if (reprint) {
    if (
      existing.validatedListenerPid !== undefined &&
      existing.validatedListenerPid === candidate.snapshotListenerPid
    ) {
      // Late scans still need the validated PID until a live lookup checks the reprint.
      candidate.validatedListenerPid = existing.validatedListenerPid
      candidate.pendingReprintAt = args.timestamp
    } else {
      candidate.reprintListenerPid = existing.validatedListenerPid ?? existing.reprintListenerPid
    }
  }
  // SSH has no terminal attribution and retains a single winner.
  if (!args.local && cached && cached.ptyId !== args.ptyId) {
    args.cache.delete(key, cached)
  }
  args.cache.set(key, candidate)
  const changedEvents = enforceAdvertisedUrlCacheLimit(args)
  const mayBeExternal = mayBeWebsite(candidate) && args.currentScanState?.kind !== 'present'
  if (
    (existing?.origin !== candidate.origin ||
      (reprint && previous?.origin !== candidate.origin && args.cache.get(key) === candidate)) &&
    (!mayBeExternal || args.announcedExternalOrigins.announce(args.worktreeId, candidate))
  ) {
    changedEvents.push({ worktreeId: args.worktreeId, port })
  }
  return dedupeChangeEvents(changedEvents)
}

function enforceAdvertisedUrlCacheLimit(args: {
  cache: AdvertisedUrlCache
  maxCacheEntries: number
}): AdvertisedUrlChangeEvent[] {
  if (args.cache.size <= args.maxCacheEntries) {
    return []
  }
  const entries = Array.from(args.cache.entries()).sort(
    (left, right) => left[1].lastSeenAt - right[1].lastSeenAt
  )
  const overflow = args.cache.size - args.maxCacheEntries
  const removedEvents: AdvertisedUrlChangeEvent[] = []
  for (let index = 0; index < overflow; index++) {
    const [key, entry] = entries[index]
    args.cache.delete(key, entry)
    removedEvents.push({
      worktreeId: worktreeIdFromCacheKey(key, entry.port),
      port: entry.port
    })
  }
  return removedEvents
}
