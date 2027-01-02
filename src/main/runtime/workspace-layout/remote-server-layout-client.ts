// Coordinates one upstream layout.subscribe per layout.remoteClient.v1 paired server in desktop main.
// Fans out window-scoped frames via RemoteServerWindowFanout and backs splitWorkspaceLayoutPort from memory.

import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '#shared/remote-runtime/host-status/runtime-host-status'
import { MAIN_WINDOW_KEY, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { WorkspaceShare } from '#shared/window-ownership/window-group-claims'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getWorktreeIdFromHostIdentity } from '#shared/worktree/host-qualified-identity'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import type { WorkspaceTabOverviewEntry } from '../window-ownership/window-hidden-tabs-overview'
import { createStreamFailureLogger } from '../terminal/surface/workspace-layout-stream-hydration'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  applyRemoteDirectCommand,
  applyRemoteOwnershipCommand,
  environmentIdOfHost,
  environmentIdOfWorkspace,
  readRemoteWorkspaceTabOverview,
  remoteTabLabel
} from './remote-server-layout-ownership-port'
import {
  listCachedWorkspaces,
  snapshotMapFromRemoteCache,
  type RemoteServerLayoutTransport,
  type RemoteSplitWorkspaceLayouts,
  type SubscribeRemoteWindowOptions
} from './remote-server-layout-types'
import {
  RemoteServerUpstreamSession,
  type RemoteLayoutStructuralDelta
} from './remote-server-upstream-session'
import {
  classifyRemoteStatusDecision,
  DowngradeTransitionGuard,
  emitCommitListeners,
  lacksRemoteClientCapability,
  syncActivatedSession
} from './remote-server-pure-client-downgrade'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

export type {
  RemoteLayoutUpstreamCallbacks,
  RemoteServerLayoutTransport,
  RemoteSplitWorkspaceLayouts
} from './remote-server-layout-types'

const NOOP_UNSUB = { unsubscribe: () => {} }

export class RemoteServerLayoutManager implements RemoteSplitWorkspaceLayouts {
  readonly partitions = new RemoteServerPureClientPartitions()
  private readonly sessions = new Map<string, RemoteServerUpstreamSession>()
  private readonly pureClientEnvs = new Map<string, { pairingRevision: number; identity: string }>()
  private readonly refusedByEnv = new Map<string, { identity: string; code: string }>()
  private readonly commitListeners = new Set<(environmentId: string) => void>()
  private readonly downgradeGuard = new DowngradeTransitionGuard({
    getTransport: () => this.transport,
    isPureClient: (envId) => this.pureClientEnvs.has(envId),
    getRefusedIdentity: (envId) => this.refusedByEnv.get(envId)?.identity
  })
  private readonly logFailure = createStreamFailureLogger()
  private transport: RemoteServerLayoutTransport | null = null
  private detachStatus: (() => void) | null = null

  constructor(
    readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare
  ) {}

  attachTransport(transport: RemoteServerLayoutTransport): () => void {
    this.detachTransport()
    this.transport = transport
    this.detachStatus = transport.onStatusChanged((snapshot) => this.handleStatus(snapshot))
    for (const snapshot of transport.getInitialStatuses()) {
      this.handleStatus(snapshot)
    }
    return () => {
      if (this.transport === transport) {
        this.detachTransport()
      }
    }
  }

  isPureClientEnvironment = (envId: string): boolean => this.pureClientEnvs.has(envId)
  listPureClientEnvironments = (): Iterable<string> => this.pureClientEnvs.keys()
  isPureClientHost = (hostId: ExecutionHostId): boolean => {
    const envId = environmentIdOfHost(hostId) ?? ''
    return this.isPureClientEnvironment(envId) || this.partitions.activePureEnvs.has(envId)
  }
  isOutdatedHost = (hostId: ExecutionHostId): boolean =>
    lacksRemoteClientCapability(this.transport?.getStatus(environmentIdOfHost(hostId) ?? ''))
  isRuntimePartitionFrozen = (hostId: string | null | undefined): boolean =>
    this.partitions.isRuntimePartitionFrozen(hostId)
  isPureClientOrFrozen = (envId: string): boolean =>
    this.pureClientEnvs.has(envId) ||
    this.partitions.isRuntimePartitionFrozen(toRuntimeExecutionHostId(envId))
  isPartitionExcludedFromLocalCaches = (hostId: string | null | undefined): boolean =>
    this.partitions.isPartitionExcludedFromLocalCaches(hostId, this.isPureClientEnvironment)

  setHandoverSettled = (
    envId: string,
    settled: boolean,
    stored?: WorkspaceSessionState | null,
    windowKey = MAIN_WINDOW_KEY
  ): boolean => {
    const snap = settled ? snapshotMapFromRemoteCache(this.sessions.get(envId)?.cache) : null
    return this.partitions.setHandoverSettled(envId, settled, snap, stored, windowKey)
  }

  onWindowClosed = (windowKey: string): void =>
    this.partitions.onWindowClosed(windowKey, this.cacheFor)

  cacheFor = (envId: string): RemoteServerLayoutCache | undefined => this.sessions.get(envId)?.cache

  onLayoutCommitted(listener: (environmentId: string) => void): () => void {
    this.commitListeners.add(listener)
    return () => void this.commitListeners.delete(listener)
  }

  subscribeForWindow(options: SubscribeRemoteWindowOptions): { unsubscribe: () => void } {
    if (!this.transport) {
      options.emit({ type: 'end' })
      return NOOP_UNSUB
    }
    const { environmentId } = options
    if (!this.pureClientEnvs.has(environmentId)) {
      const current = this.transport.getStatus(environmentId)
      if (current) {
        this.handleStatus(current)
      }
    }
    const refused = this.refusedByEnv.get(environmentId)
    if (refused) {
      ;(options.onRefused ?? (() => options.emit({ type: 'end' })))(refused.code)
      return NOOP_UNSUB
    }
    const active = this.pureClientEnvs.get(environmentId)
    if (!active) {
      options.emit({ type: 'end' })
      return NOOP_UNSUB
    }
    const session = this.getOrCreateSession(environmentId, active.pairingRevision, active.identity)
    const sub = session.fanout.subscribe({ ...options, deferInitialSnapshot: options.refresh })
    if (options.refresh && !session.refreshUpstream('window layout stream resync')) {
      sub.sendCachedSnapshot()
    } else if (!options.refresh) {
      session.ensureUpstream()
    }
    return sub
  }

  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (workspaces.length === 0 || this.sessions.size === 0) {
      return
    }
    for (const envId of new Set(workspaces.map(environmentIdOfWorkspace))) {
      if (envId) {
        this.sessions.get(envId)?.fanout.publishOwnerChange(workspaces)
      }
    }
  }

  readWorkspace = (ws: WorkspaceIdentity): WorkspaceLayout | undefined =>
    this.activeSessionOf(ws)?.cache.desktopLayout(getWorktreeIdFromHostIdentity(ws))?.layout

  hasWorkspace = (ws: WorkspaceIdentity): boolean =>
    this.activeSessionOf(ws)?.cache.get(getWorktreeIdFromHostIdentity(ws)) !== undefined

  hasWorkspaceForRepo = (hostId: ExecutionHostId, repoId: string): boolean =>
    this.listWorkspaces().some(
      (ws) => ws.hostId === hostId && ws.workspaceKey.startsWith(`${repoId}::`)
    )

  listWorkspaces = () => listCachedWorkspaces(this.sessions, this.pureClientEnvs)

  hasLayoutPartition = (ws: WorkspaceIdentity): boolean =>
    Boolean(this.activeSessionOf(ws)?.cache.hadLiveSnapshot)

  tabLabel = (ws: WorkspaceIdentity, tabId: string): string | null =>
    this.activeSessionOf(ws)?.cache
      ? remoteTabLabel(this.activeSessionOf(ws)!.cache, getWorktreeIdFromHostIdentity(ws), tabId)
      : null

  readWorkspaceTabOverview = (ws: WorkspaceIdentity): WorkspaceTabOverviewEntry[] =>
    readRemoteWorkspaceTabOverview(ws, this.activeSessionOf(ws), this.partitions.readDesktopOverlay)

  applyInCommit = async (
    ws: WorkspaceIdentity,
    command: GroupLayoutCommand,
    commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean
  ): Promise<LayoutApplyReply> => {
    const session = this.activeSessionOf(ws)
    return session && this.transport
      ? applyRemoteOwnershipCommand(session, this.transport, ws, command, commit)
      : { ok: false, code: 'workspace_not_found' }
  }

  /** Forward an ownership-validated group command that did not require a cross-owner transfer. */
  applyDirect(
    ws: WorkspaceIdentity,
    command: GroupLayoutCommand
  ): Promise<LayoutApplyReply> | null {
    const envId = environmentIdOfWorkspace(ws)
    if (!envId || !this.pureClientEnvs.has(envId)) {
      return null
    }
    const session = this.sessions.get(envId)
    return session && this.transport
      ? applyRemoteDirectCommand(session, this.transport, ws, command)
      : Promise.resolve({ ok: false, code: 'workspace_not_found' })
  }

  forgetEnvironment(environmentId: string, options?: { removeLastSeen?: boolean }): void {
    this.downgradeGuard.bump(environmentId)
    this.partitions.cancelPendingDowngrades(environmentId)
    this.pureClientEnvs.delete(environmentId)
    this.refusedByEnv.delete(environmentId)
    this.sessions.get(environmentId)?.teardown()
    this.sessions.delete(environmentId)
    if (options?.removeLastSeen) {
      this.partitions.onEnvironmentRemoved(environmentId)
    }
  }

  dispose = (): void => {
    this.detachTransport()
    this.commitListeners.clear()
    this.partitions.dispose()
  }

  handleStatus(snapshot: RuntimeHostStatusSnapshot): void {
    const { environmentId } = snapshot
    const decision = classifyRemoteStatusDecision(
      snapshot,
      this.pureClientEnvs.has(environmentId),
      this.refusedByEnv.get(environmentId),
      () => this.refusedByEnv.delete(environmentId)
    )
    if (decision.kind === 'ignore') {
      return
    }
    if (decision.kind === 'forget') {
      this.forgetEnvironment(environmentId)
      if (decision.retired && this.transport?.isManuallyDisconnected?.(environmentId)) {
        this.partitions.onConnectionRetired(environmentId)
      }
      return
    }
    if (decision.kind === 'downgrade') {
      this.forgetEnvironment(environmentId)
      const guard = this.downgradeGuard.verified(environmentId)
      this.partitions.onPureClientDowngraded(environmentId, guard)
      return
    }
    this.downgradeGuard.bump(environmentId)
    if (decision.kind === 'activate') {
      this.activatePureClient(snapshot, decision.identity)
      return
    }
    this.partitions.cancelPendingDowngrades(environmentId)
    if (decision.ready) {
      this.sessions.get(environmentId)?.reconnectNowIfIdle()
    }
  }

  private activatePureClient(snapshot: RuntimeHostStatusSnapshot, identity: string): void {
    const { environmentId, pairingRevision, transport } = snapshot
    const prev = this.pureClientEnvs.get(environmentId)
    this.pureClientEnvs.set(environmentId, { pairingRevision, identity })
    this.partitions.onPureClientActivated(environmentId)
    const session = this.getOrCreateSession(environmentId, pairingRevision, identity)
    syncActivatedSession(session, prev, pairingRevision, identity, transport === 'ready')
  }

  private activeSessionOf(ws: WorkspaceIdentity): RemoteServerUpstreamSession | undefined {
    const envId = environmentIdOfWorkspace(ws)
    return envId && this.pureClientEnvs.has(envId) ? this.sessions.get(envId) : undefined
  }

  private getOrCreateSession(
    envId: string,
    pairingRevision: number,
    identity: string
  ): RemoteServerUpstreamSession {
    const existing = this.sessions.get(envId)
    if (existing) {
      return existing
    }
    const session = new RemoteServerUpstreamSession(envId, pairingRevision, identity, {
      getTransport: () => this.transport,
      isActive: () => this.pureClientEnvs.has(envId),
      shareForWindow: this.shareForWindow,
      logFailure: this.logFailure,
      readOverlay: () => this.partitions.readDesktopOverlay(envId),
      onRefused: (code) => {
        this.refusedByEnv.set(envId, { identity: session.statusIdentity, code })
        this.pureClientEnvs.delete(envId)
        this.sessions.delete(envId)
        const guard = this.downgradeGuard.refused(envId, session.statusIdentity)
        this.partitions.onPureClientDowngraded(envId, guard)
      },
      onCommitted: (delta) => this.notifyLayoutCommitted(envId, delta)
    })
    this.sessions.set(envId, session)
    return session
  }

  private detachTransport(): void {
    this.downgradeGuard.onTransportDetached()
    this.detachStatus?.()
    this.detachStatus = null
    this.transport = null
    this.partitions.cancelPendingDowngrades()
    this.sessions.forEach((_session, id) => this.forgetEnvironment(id))
    this.pureClientEnvs.clear()
    this.refusedByEnv.clear()
  }

  private notifyLayoutCommitted(envId: string, delta: RemoteLayoutStructuralDelta): void {
    this.partitions.noteCacheCommit(envId, this.sessions.get(envId)?.cache, delta)
    emitCommitListeners(this.commitListeners, envId, this.logFailure, delta.notifyCommit)
  }
}
