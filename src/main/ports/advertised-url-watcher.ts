// Per-PTY buffers preserve split ANSI/URLs; cache printed dev-server origins rather than kernel bind addresses.
import {
  MAX_CACHE_ENTRIES,
  bufferPendingPtyOutput,
  PtyBuffer,
  cacheKey,
  dedupeChangeEvents,
  extractUrlCandidates,
  observedListenersByPort,
  worktreeIdFromCacheKey,
  type CacheKey,
  type ListenerScanState
} from './advertised-url-parsing'
import { WorkspacePortScanOrder } from './workspace-port-scan-order'
import {
  AnnouncedExternalOrigins,
  considerAdvertisedUrl,
  type CachedAdvertisedUrl
} from './advertised-url-cache-update'
import {
  collectTrackedAdvertisedUrlWorktreeIds,
  evictAdvertisedUrlsAfterScan,
  listenerScanState,
  lookupBestAdvertisedUrl,
  pruneOrphanedLocalSnapshots,
  updateAdvertisedUrlScanSnapshots,
  type AdvertisedUrlScanSnapshot
} from './advertised-url-reconciliation'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { getPtyExecutionHost } from '../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { WorkspacePortAdvertisedUrlChangedEvent } from '../../shared/workspace/ports/workspace-ports'

export type HostKind = 'custom' | 'loopback' | 'private-ip' | 'public-ip'

export type AdvertisedUrl = {
  origin: string
  host: string
  hostKind: HostKind
  protocol: 'http' | 'https'
  port: number
  ptyId: string
  lastSeenAt: number
  validatedListenerPid?: number
}

export type AdvertisedUrlChangeEvent = {
  worktreeId: string
  port: number
}

export type AdvertisedUrlListenerObservation = {
  port: number
  pid?: number
  terminalPtyId?: string
}

export type AdvertisedUrlWatcherOptions = {
  now?: () => number
  maxCacheEntries?: number
}

export class AdvertisedUrlWatcher {
  private readonly buffers = new Map<string, PtyBuffer>()
  private readonly ptyToWorktree = new Map<string, string>()
  private readonly localPtys = new Set<string>()
  private readonly pending = new Map<string, string>()
  private readonly cache = new Map<CacheKey, CachedAdvertisedUrl>()
  readonly localScans = new WorkspacePortScanOrder()
  private readonly scanSnapshots = new Map<string, AdvertisedUrlScanSnapshot>()
  private readonly validationBaselines = new Map<CacheKey, ListenerScanState>()
  private readonly startupAbsentAllowances = new Set<CacheKey>()
  private readonly announcedExternalOrigins: AnnouncedExternalOrigins
  private readonly listeners = new Set<(event: WorkspacePortAdvertisedUrlChangedEvent) => void>()
  private readonly now: () => number
  private readonly maxCacheEntries: number

  constructor(options: AdvertisedUrlWatcherOptions = {}) {
    this.now = options.now ?? Date.now
    this.maxCacheEntries = options.maxCacheEntries ?? MAX_CACHE_ENTRIES
    this.announcedExternalOrigins = new AnnouncedExternalOrigins(this.maxCacheEntries)
  }

  onDidChange(listener: (event: WorkspacePortAdvertisedUrlChangedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  bindPty(ptyId: string, worktreeId: string, connectionId: string | null = null): void {
    const local = connectionId === null && getPtyExecutionHost(ptyId) === null
    const pending = this.pending.get(ptyId)
    this.ptyToWorktree.set(ptyId, worktreeId)
    if (local) {
      const first = this.localPtys.size === 0
      this.localPtys.add(ptyId)
      if (first) {
        this.emitChange({ kind: 'first-local-pty' })
      }
    } else {
      this.localPtys.delete(ptyId)
    }
    if (pending !== undefined) {
      this.pending.delete(ptyId)
      this.ingest(ptyId, pending)
    }
  }

  unbindPty(ptyId: string): void {
    this.ptyToWorktree.delete(ptyId)
    this.localPtys.delete(ptyId)
    this.buffers.delete(ptyId)
    this.pending.delete(ptyId)
    const removedEvents: AdvertisedUrlChangeEvent[] = []
    for (const [key, entry] of this.cache) {
      if (entry.ptyId !== ptyId) {
        continue
      }
      // SSH forwards lack listener PIDs; PTY teardown supplies expiry evidence.
      this.cache.delete(key)
      this.validationBaselines.delete(key)
      this.startupAbsentAllowances.delete(key)
      const worktreeId = worktreeIdFromCacheKey(key, entry.port)
      removedEvents.push({ worktreeId, port: entry.port })
    }
    for (const event of removedEvents) {
      this.emitChange(event)
    }
  }

  forgetWorktree(worktreeId: string): void {
    this.localScans.forgetWorktree(worktreeId)
    // Reused worktree IDs must not inherit removed-worktree scan baselines. A teammate's own
    // terminals (bound under their key) go with the Home they run in.
    for (const [ptyId, boundWorktreeId] of this.ptyToWorktree) {
      if (physicalWorkspaceOf(boundWorktreeId) !== worktreeId) {
        continue
      }
      this.ptyToWorktree.delete(ptyId)
      this.localPtys.delete(ptyId)
      this.buffers.delete(ptyId)
    }

    this.scanSnapshots.delete(worktreeId)
    this.announcedExternalOrigins.forgetWorktree(worktreeId)
    const removedEvents: AdvertisedUrlChangeEvent[] = []
    for (const [key, entry] of this.cache) {
      const entryWorktreeId = worktreeIdFromCacheKey(key, entry.port)
      if (physicalWorkspaceOf(entryWorktreeId) !== worktreeId) {
        continue
      }
      this.cache.delete(key)
      this.validationBaselines.delete(key)
      this.startupAbsentAllowances.delete(key)
      removedEvents.push({ worktreeId: entryWorktreeId, port: entry.port })
    }
    for (const event of dedupeChangeEvents(removedEvents)) {
      this.emitChange(event)
    }
  }

  ingest(ptyId: string, chunk: string, now?: number): void {
    if (!chunk) {
      return
    }
    const worktreeId = this.ptyToWorktree.get(ptyId)
    if (!worktreeId) {
      // Daemon data can precede spawn-handler workspace binding; replay on bindPty.
      bufferPendingPtyOutput(this.pending, ptyId, chunk)
      return
    }
    let buffer = this.buffers.get(ptyId)
    if (!buffer) {
      buffer = new PtyBuffer()
      this.buffers.set(ptyId, buffer)
    }
    const finalized = buffer.ingest(chunk)
    if (!finalized) {
      return
    }
    const timestamp = now ?? this.now()
    for (const url of extractUrlCandidates(finalized)) {
      const listeners = this.scanSnapshots.get(worktreeId)?.listeners
      const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
      const events = considerAdvertisedUrl({
        url,
        ptyId,
        worktreeId,
        timestamp,
        cache: this.cache,
        validationBaselines: this.validationBaselines,
        startupAbsentAllowances: this.startupAbsentAllowances,
        announcedExternalOrigins: this.announcedExternalOrigins,
        currentScanState: listeners && listenerScanState(listeners, port),
        maxCacheEntries: this.maxCacheEntries
      })
      for (const event of events) {
        this.emitChange(event)
      }
    }
  }

  private emitChange(event: WorkspacePortAdvertisedUrlChangedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[advertised-url-watcher] listener failed', error)
      }
    }
  }

  lookup(
    worktreeId: string,
    port: number,
    currentListenerPid?: number,
    listenerPtyId?: string
  ): AdvertisedUrl | undefined {
    const entry = this.cache.get(cacheKey(worktreeId, port))
    if (entry && currentListenerPid !== undefined) {
      if (entry.pendingReprint) {
        const sameListener =
          entry.validatedListenerPid !== undefined &&
          entry.validatedListenerPid === currentListenerPid
        if (!sameListener && (listenerPtyId === undefined || listenerPtyId !== entry.ptyId)) {
          // A reprint can only re-pin to a listener owned by the same terminal.
          this.invalidate(worktreeId, port)
          return undefined
        }
        entry.validatedListenerPid = currentListenerPid
        entry.pendingReprint = false
      } else if (entry.validatedListenerPid === undefined) {
        entry.validatedListenerPid = currentListenerPid
      } else if (entry.validatedListenerPid !== currentListenerPid) {
        // A changed listener PID invalidates the old banner.
        this.invalidate(worktreeId, port)
        return undefined
      }
    }
    return entry
  }

  invalidate(worktreeId: string, port: number): void {
    const key = cacheKey(worktreeId, port)
    this.validationBaselines.delete(key)
    this.startupAbsentAllowances.delete(key)
    if (this.cache.delete(key)) {
      this.emitChange({ worktreeId, port })
    }
  }

  /** Bind unvalidated URLs to capture-time listener state; later absent/changed listeners cannot bless them. */
  reconcileScan(
    worktreeIds: readonly string[],
    observations: readonly AdvertisedUrlListenerObservation[]
  ): void {
    const observedByPort = observedListenersByPort(observations)
    this.reconcileObservedWorkspaces('ssh', new Map(worktreeIds.map((id) => [id, observedByPort])))
  }

  reconcileWorkspaces(
    observations: ReadonlyMap<string, readonly AdvertisedUrlListenerObservation[]>,
    fullScan = false,
    isCurrent?: (worktreeId: string) => boolean
  ): void {
    if (fullScan) {
      pruneOrphanedLocalSnapshots(this.scanSnapshots, observations, isCurrent)
    }
    this.reconcileObservedWorkspaces(
      'local',
      new Map([...observations].map(([id, listeners]) => [id, observedListenersByPort(listeners)])),
      listenerPtyIdsByWorktree(observations)
    )
  }

  private reconcileObservedWorkspaces(
    source: AdvertisedUrlScanSnapshot['source'],
    observations: ReadonlyMap<string, Map<number, number | undefined>>,
    listenerPtyIds?: ReadonlyMap<string, ReadonlyMap<number, string | undefined>>
  ): void {
    const removedEvents = evictAdvertisedUrlsAfterScan({
      source,
      observations,
      listenerPtyIds,
      cache: this.cache,
      validationBaselines: this.validationBaselines,
      startupAbsentAllowances: this.startupAbsentAllowances
    })
    this.announcedExternalOrigins.forgetListening(observations)
    updateAdvertisedUrlScanSnapshots(this.scanSnapshots, source, observations)
    for (const event of removedEvents) {
      this.emitChange(event)
    }
  }

  hasLocalScanEvidence(): boolean {
    // Local banners always have a bound local PTY. Unbinding evicts its cached URLs.
    return (
      this.localPtys.size > 0 ||
      Array.from(this.pending.keys()).some((id) => getPtyExecutionHost(id) === null) ||
      Array.from(this.scanSnapshots.values()).some((snapshot) => snapshot.source === 'local')
    )
  }

  getTrackedWorktreeIds(): Set<string> {
    return collectTrackedAdvertisedUrlWorktreeIds(this.cache, this.scanSnapshots)
  }

  /** SSH scans span workspaces; evict mismatched listener PIDs and pin only the winning URL. */
  lookupBest(
    worktreeIds: readonly string[],
    port: number,
    currentListenerPid?: number
  ): AdvertisedUrl | undefined {
    return lookupBestAdvertisedUrl({
      worktreeIds,
      port,
      currentListenerPid,
      cache: this.cache,
      validationBaselines: this.validationBaselines,
      startupAbsentAllowances: this.startupAbsentAllowances,
      onEvict: (worktreeId) => this.emitChange({ worktreeId, port })
    })
  }

  clear(): void {
    this.localScans.clear()
    this.buffers.clear()
    this.ptyToWorktree.clear()
    this.localPtys.clear()
    this.pending.clear()
    this.cache.clear()
    this.scanSnapshots.clear()
    this.validationBaselines.clear()
    this.startupAbsentAllowances.clear()
    this.announcedExternalOrigins.clear()
  }
}

function listenerPtyIdsByWorktree(
  observations: ReadonlyMap<string, readonly AdvertisedUrlListenerObservation[]>
): Map<string, Map<number, string | undefined>> {
  const result = new Map<string, Map<number, string | undefined>>()
  for (const [worktreeId, listeners] of observations) {
    const byPort = new Map<number, string | undefined>()
    for (const observation of listeners) {
      if (
        !byPort.has(observation.port) ||
        byPort.get(observation.port) === observation.terminalPtyId
      ) {
        byPort.set(observation.port, observation.terminalPtyId)
      } else {
        byPort.set(observation.port, undefined)
      }
    }
    result.set(worktreeId, byPort)
  }
  return result
}

/** Process-wide singleton fed by the runtime and read by scanner enrichment. */
export const advertisedUrlWatcher = new AdvertisedUrlWatcher()
