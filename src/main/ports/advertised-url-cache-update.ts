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
import type { AdvertisedUrl, AdvertisedUrlChangeEvent } from './advertised-url-watcher'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'

export type CachedAdvertisedUrl = AdvertisedUrl & {
  snapshotListenerPid?: number
  reprintListenerPid?: number
  pendingReprint?: boolean
  previousCommand?: boolean
  restartBanner?: boolean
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

export function considerAdvertisedUrl(args: {
  url: URL
  ptyId: string
  worktreeId: string
  timestamp: number
  cache: Map<CacheKey, CachedAdvertisedUrl>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
  announcedExternalOrigins: AnnouncedExternalOrigins
  currentScanState: ListenerScanState | undefined
  maxCacheEntries: number
}): AdvertisedUrlChangeEvent[] {
  const protocol = args.url.protocol === 'https:' ? 'https' : 'http'
  const port = args.url.port ? Number(args.url.port) : protocol === 'https' ? 443 : 80
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return []
  }
  const hostname = args.url.hostname
  if (isUnspecifiedHost(hostname)) {
    return []
  }
  const key = cacheKey(args.worktreeId, port)
  const prior = args.cache.get(key)
  // Rank origins within a command. An older scan still describes the previous launch.
  const restarted = prior?.ptyId === args.ptyId && prior.previousCommand === true
  const existing = restarted ? undefined : prior
  const restartBanner =
    restarted ||
    (prior?.ptyId === args.ptyId &&
      prior.restartBanner === true &&
      prior.validatedListenerPid === undefined)
  const currentScanState = restartBanner ? undefined : args.currentScanState
  const candidate: CachedAdvertisedUrl = {
    ...(restartBanner ? { restartBanner: true } : {}),
    origin: `${protocol}://${formatHostForOrigin(args.url)}${isDefaultPort(protocol, port) ? '' : `:${port}`}`,
    host: hostname,
    hostKind: classifyHost(hostname),
    protocol,
    port,
    ptyId: args.ptyId,
    lastSeenAt: args.timestamp,
    snapshotListenerPid: currentScanState?.kind === 'present' ? currentScanState.pid : undefined
  }
  const reprint = existing?.ptyId === candidate.ptyId && existing.origin === candidate.origin
  if (
    existing &&
    (reprint
      ? existing.validatedListenerPid !== undefined &&
        existing.validatedListenerPid === candidate.snapshotListenerPid
      : !shouldReplace(existing, candidate))
  ) {
    if (reprint) {
      // Late scans still need the validated PID until a live lookup checks the reprint.
      existing.pendingReprint = true
    }
    existing.lastSeenAt = args.timestamp
    return []
  }

  if (reprint) {
    // A partial validation can serve read-only results without consuming the new startup allowance.
    candidate.reprintListenerPid = existing.validatedListenerPid ?? existing.reprintListenerPid
  }
  args.cache.set(key, candidate)
  if (currentScanState) {
    args.validationBaselines.set(key, currentScanState)
    if (currentScanState.kind === 'absent') {
      args.startupAbsentAllowances.add(key)
    } else {
      args.startupAbsentAllowances.delete(key)
    }
  } else {
    args.validationBaselines.delete(key)
    args.startupAbsentAllowances.add(key)
  }
  const changedEvents = enforceAdvertisedUrlCacheLimit(args)
  const mayBeExternal = mayBeWebsite(candidate) && currentScanState?.kind !== 'present'
  if (
    existing?.origin !== candidate.origin &&
    (!mayBeExternal || args.announcedExternalOrigins.announce(args.worktreeId, candidate))
  ) {
    changedEvents.push({ worktreeId: args.worktreeId, port })
  }
  return dedupeChangeEvents(changedEvents)
}

function enforceAdvertisedUrlCacheLimit(args: {
  cache: Map<CacheKey, AdvertisedUrl>
  validationBaselines: Map<CacheKey, ListenerScanState>
  startupAbsentAllowances: Set<CacheKey>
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
    args.cache.delete(key)
    args.validationBaselines.delete(key)
    args.startupAbsentAllowances.delete(key)
    removedEvents.push({
      worktreeId: worktreeIdFromCacheKey(key, entry.port),
      port: entry.port
    })
  }
  return removedEvents
}
