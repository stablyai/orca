// Deferred downgrade coordination and stale-transition guards for pure-client paired servers.

import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import type {
  LastSeenProjectionResult,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import { hasRemoteClientCapability, statusIdentityOf } from './remote-server-layout-ownership-port'
import {
  snapshotMapFromRemoteCache,
  updatedEntriesFromRemoteCache,
  type ReadableRemoteLayoutCache,
  type RemoteLayoutStructuralDelta,
  type RemoteServerLayoutTransport
} from './remote-server-layout-types'

export class DeferredDowngradeCoordinator {
  private readonly pending = new Map<string, () => boolean>()
  private readonly afterLoad: (() => void)[] = []
  private readonly deferredCommits = new Map<string, () => void>()
  private readyPromise: Promise<void> = Promise.resolve()
  private loadGeneration = 0
  private loaded = true

  get isLoaded(): boolean {
    return this.loaded
  }

  has(environmentId: string): boolean {
    return this.pending.has(environmentId)
  }

  delete(environmentId: string, clearDeferredCommit = false): boolean {
    if (clearDeferredCommit) {
      this.deferredCommits.delete(environmentId)
    }
    return this.pending.delete(environmentId)
  }

  deferCommit(environmentId: string, fn: () => void): void {
    this.deferredCommits.set(environmentId, fn)
  }

  ready = (): Promise<void> => this.readyPromise

  /** Run immediately when disk loads finished; otherwise once the current load finishes, before deferred commits. */
  whenLoaded(fn: () => void): void {
    if (this.loaded) {
      fn()
      return
    }
    this.afterLoad.push(fn)
  }

  beginLoad(
    loadBoth: Promise<unknown>,
    onFlushed: (envId: string, stillApplies: () => boolean) => void
  ): void {
    const generation = ++this.loadGeneration
    this.loaded = false
    this.pending.clear()
    this.afterLoad.length = 0
    this.deferredCommits.clear()
    this.readyPromise = loadBoth.then(() => {
      if (generation !== this.loadGeneration) {
        return
      }
      this.loaded = true
      const entries = [...this.pending]
      this.pending.clear()
      for (const [envId, stillApplies] of entries) {
        onFlushed(envId, stillApplies)
      }
      const afterLoad = this.afterLoad.splice(0)
      afterLoad.forEach((fn) => fn())
      const commits = [...this.deferredCommits.values()]
      this.deferredCommits.clear()
      commits.forEach((fn) => fn())
    })
  }

  enqueueOrApply(
    environmentId: string,
    stillApplies: (() => boolean) | undefined,
    onDeferred: () => void,
    onApply: () => void
  ): void {
    if (!this.loaded) {
      this.pending.set(environmentId, stillApplies ?? (() => true))
      onDeferred()
      return
    }
    if (!stillApplies || stillApplies()) {
      onApply()
    }
  }

  cancel(environmentId?: string): string[] {
    if (environmentId !== undefined) {
      return this.pending.delete(environmentId) ? [environmentId] : []
    }
    const ids = [...this.pending.keys()]
    this.pending.clear()
    return ids
  }

  dispose(): void {
    this.loadGeneration += 1
    this.pending.clear()
    this.afterLoad.length = 0
    this.deferredCommits.clear()
  }
}

export function handBackOnDowngrade(options: {
  environmentId: string
  handBack: LastSeenProjectionResult | null
  hasSaved: boolean
  onHandBackToStore?: (hostId: ExecutionHostId, session: WorkspaceSessionState) => void
}): boolean {
  const { environmentId, handBack, hasSaved, onHandBackToStore } = options
  if (handBack?.incomplete) {
    console.warn(
      `[pure-client-partitions] skipping downgrade handback for ${environmentId}: last-seen projection is incomplete`
    )
    return false
  }
  if (handBack && onHandBackToStore) {
    onHandBackToStore(toRuntimeExecutionHostId(environmentId), handBack.session)
    return true
  }
  return !hasSaved
}

export function disposePartitionStores(
  stores: readonly (readonly [label: string, store: { dispose: () => void }])[]
): void {
  for (const [label, store] of stores) {
    try {
      store.dispose()
    } catch (error) {
      console.warn(`[pure-client-partitions] failed to flush ${label} on dispose:`, error)
    }
  }
}

export function allLiveWindowsHaveSettled(
  settled: ReadonlySet<string> | undefined,
  liveKeys: readonly string[],
  reportingWindowKey?: string
): boolean {
  if (!settled || settled.size === 0) {
    return false
  }
  return liveKeys.length === 0
    ? Boolean(reportingWindowKey ? settled.has(reportingWindowKey) : settled.size > 0)
    : liveKeys.every((key) => settled.has(key))
}

export class DowngradeTransitionGuard {
  private transportGeneration = 0
  private readonly envTokens = new Map<string, number>()

  constructor(
    private readonly state: {
      readonly getTransport: () => RemoteServerLayoutTransport | null
      readonly isPureClient: (environmentId: string) => boolean
      readonly getRefusedIdentity: (environmentId: string) => string | undefined
    }
  ) {}

  onTransportDetached(): void {
    this.transportGeneration += 1
    this.envTokens.clear()
  }

  bump(environmentId: string): number {
    const next = (this.envTokens.get(environmentId) ?? 0) + 1
    this.envTokens.set(environmentId, next)
    return next
  }

  verified(environmentId: string): () => boolean {
    const generation = this.transportGeneration
    const token = this.bump(environmentId)
    const transport = this.state.getTransport()
    return () => {
      if (
        this.transportGeneration !== generation ||
        this.state.getTransport() !== transport ||
        this.envTokens.get(environmentId) !== token ||
        this.state.isPureClient(environmentId)
      ) {
        return false
      }
      const latest = transport?.getStatus(environmentId)
      return (
        !latest ||
        (!latest.retired &&
          latest.verification === 'verified' &&
          !hasRemoteClientCapability(latest))
      )
    }
  }

  refused(environmentId: string, identity: string): () => boolean {
    const generation = this.transportGeneration
    const token = this.bump(environmentId)
    return () =>
      this.transportGeneration === generation &&
      this.state.getTransport() !== null &&
      this.envTokens.get(environmentId) === token &&
      this.state.getRefusedIdentity(environmentId) === identity
  }
}

export function applyCacheCommitToPartitionStores(
  lastSeen: RemoteServerLastSeenStore,
  overlay: RemoteServerDesktopOverlayStore,
  envId: string,
  cache: ReadableRemoteLayoutCache,
  delta?: RemoteLayoutStructuralDelta
): void {
  if (delta?.kind === 'delta') {
    lastSeen.updateWorkspacesDelta(
      envId,
      updatedEntriesFromRemoteCache(cache, delta.updatedKeys),
      delta.removedKeys
    )
    overlay.removeWorkspaces(envId, delta.removedKeys)
    return
  }
  const snapshot = snapshotMapFromRemoteCache(cache)
  if (snapshot) {
    overlay.removeWorkspaces(envId, lastSeen.update(envId, snapshot))
  }
}

type RemoteStatusDecision =
  | { readonly kind: 'forget'; readonly removeLastSeen: boolean }
  | { readonly kind: 'ignore' }
  | { readonly kind: 'downgrade' }
  | { readonly kind: 'activate'; readonly identity: string }
  | { readonly kind: 'reconnect'; readonly ready: boolean }

/** A verified paired server without layout.remoteClient.v1: main holds neither its layouts nor its catalog. */
export function lacksRemoteClientCapability(
  snapshot: RuntimeHostStatusSnapshot | null | undefined
): boolean {
  return (
    snapshot?.verification === 'verified' &&
    !snapshot.retired &&
    !hasRemoteClientCapability(snapshot)
  )
}

export function classifyRemoteStatusDecision(
  snapshot: RuntimeHostStatusSnapshot,
  isPureClient: boolean,
  refused: { readonly identity: string } | undefined,
  clearRefused: () => void
): RemoteStatusDecision {
  if (snapshot.retired || snapshot.verification === 'blocked') {
    return { kind: 'forget', removeLastSeen: Boolean(snapshot.retired) }
  }
  const identity = statusIdentityOf(snapshot)
  if (refused) {
    if (refused.identity === identity) {
      return { kind: 'ignore' }
    }
    clearRefused()
  }
  const capable = hasRemoteClientCapability(snapshot)
  if (snapshot.verification === 'verified' && !capable) {
    return { kind: 'downgrade' }
  }
  if (capable && (snapshot.verification === 'verified' || !isPureClient)) {
    return { kind: 'activate', identity }
  }
  return { kind: 'reconnect', ready: snapshot.transport === 'ready' }
}

export function syncActivatedSession(
  session: {
    statusIdentity: string
    pairingRevision: number
    restart: (pairingRevision: number, identity: string) => void
    reconnectNowIfIdle: () => void
  },
  prev: { readonly pairingRevision: number; readonly identity: string } | undefined,
  pairingRevision: number,
  identity: string,
  transportReady: boolean
): void {
  session.statusIdentity = identity
  if (prev && (prev.pairingRevision !== pairingRevision || prev.identity !== identity)) {
    if (transportReady) {
      session.restart(pairingRevision, identity)
    } else {
      session.pairingRevision = pairingRevision
    }
  } else if (transportReady) {
    session.reconnectNowIfIdle()
  }
}

export function emitCommitListeners(
  listeners: ReadonlySet<(environmentId: string) => void>,
  envId: string,
  logFailure: (what: string, error: unknown) => void,
  notify = true
): void {
  if (!notify) {
    return
  }
  for (const listener of listeners) {
    try {
      listener(envId)
    } catch (error) {
      logFailure('remote commit listener', error)
    }
  }
}
