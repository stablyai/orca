// Coordinates one upstream layout.subscribe per layout.remoteClient.v1 paired server in desktop main.
// Fans out window-scoped frames via RemoteServerWindowFanout and backs splitWorkspaceLayoutPort from memory.

import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { getWorktreeIdFromHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import type { WorkspaceLayoutStreamFrame } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type {
  LayoutApplyReply,
  LayoutCommandResult
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { GroupLayoutCommand } from '../window-ownership/window-group-commit'
import type { WorkspaceTabOverviewEntry } from '../window-ownership/window-hidden-tabs-overview'
import { createStreamFailureLogger } from '../terminal/surface/workspace-layout-stream-hydration'
import type { RemoteServerLayoutCache } from './remote-server-layout-cache'
import {
  applyRemoteDirectCommand,
  applyRemoteOwnershipCommand,
  buildRemoteWorkspaceTabOverview,
  environmentIdOfHost,
  environmentIdOfWorkspace,
  hasRemoteClientCapability,
  remoteTabLabel,
  statusIdentityOf,
  translateOwnershipCommandForServer
} from './remote-server-layout-ownership-port'
import type {
  RemoteServerLayoutTransport,
  RemoteSplitWorkspaceLayouts
} from './remote-server-layout-types'
import { RemoteServerUpstreamSession } from './remote-server-upstream-session'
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
  private readonly logFailure = createStreamFailureLogger()
  private transport: RemoteServerLayoutTransport | null = null
  private detachStatus: (() => void) | null = null

  constructor(
    private readonly shareForWindow: (windowKey: string, ws: WorkspaceIdentity) => WorkspaceShare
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

  isPureClientEnvironment = (environmentId: string): boolean =>
    this.pureClientEnvs.has(environmentId)

  isPureClientHost = (hostId: ExecutionHostId): boolean =>
    this.isPureClientEnvironment(environmentIdOfHost(hostId) ?? '')

  isRuntimePartitionFrozen = (hostId: string | null | undefined): boolean =>
    this.partitions.isRuntimePartitionFrozen(hostId)

  isPureClientOrFrozen = (environmentId: string): boolean =>
    this.pureClientEnvs.has(environmentId) ||
    this.partitions.isRuntimePartitionFrozen(toRuntimeExecutionHostId(environmentId))

  isPartitionExcludedFromLocalCaches = (hostId: string | null | undefined): boolean =>
    this.partitions.isPartitionExcludedFromLocalCaches(hostId, this.isPureClientEnvironment)

  setHandoverSettled = (environmentId: string, settled: boolean): void =>
    this.partitions.setHandoverSettledFromCache(
      environmentId,
      settled,
      this.cacheFor(environmentId)
    )

  cacheFor = (environmentId: string): RemoteServerLayoutCache | undefined =>
    this.sessions.get(environmentId)?.cache

  onLayoutCommitted(listener: (environmentId: string) => void): () => void {
    this.commitListeners.add(listener)
    return () => void this.commitListeners.delete(listener)
  }

  subscribeForWindow(options: {
    readonly environmentId: string
    readonly subscriptionId: string
    readonly windowKey: string
    readonly wanted?: (key: string) => boolean
    readonly emit: (frame: WorkspaceLayoutStreamFrame) => void
    readonly onRefused?: (code: string) => void
  }): { unsubscribe: () => void } {
    if (!this.transport) {
      options.emit({ type: 'end' })
      return NOOP_UNSUB
    }
    if (!this.pureClientEnvs.has(options.environmentId)) {
      const current = this.transport.getStatus(options.environmentId)
      if (current) {
        this.handleStatus(current)
      }
    }
    const refused = this.refusedByEnv.get(options.environmentId)
    if (refused) {
      if (options.onRefused) {
        options.onRefused(refused.code)
      } else {
        options.emit({ type: 'end' })
      }
      return NOOP_UNSUB
    }
    const active = this.pureClientEnvs.get(options.environmentId)
    if (!active) {
      options.emit({ type: 'end' })
      return NOOP_UNSUB
    }
    const session = this.getOrCreateSession(
      options.environmentId,
      active.pairingRevision,
      active.identity
    )
    const sub = session.fanout.subscribe(options)
    session.ensureUpstream()
    return sub
  }

  publishOwnerChange(workspaces: readonly WorkspaceIdentity[]): void {
    if (workspaces.length === 0 || this.sessions.size === 0) {
      return
    }
    const affected = new Set<string>()
    for (const ws of workspaces) {
      const envId = environmentIdOfWorkspace(ws)
      if (envId && this.sessions.has(envId)) {
        affected.add(envId)
      }
    }
    for (const envId of affected) {
      this.sessions.get(envId)?.fanout.publishOwnerChange(workspaces)
    }
  }

  readWorkspace = (ws: WorkspaceIdentity): WorkspaceLayout | undefined =>
    this.activeSessionOf(ws)?.cache.desktopLayout(getWorktreeIdFromHostIdentity(ws))?.layout

  hasLayoutPartition = (ws: WorkspaceIdentity): boolean =>
    Boolean(this.activeSessionOf(ws)?.cache.hadLiveSnapshot)

  tabLabel = (ws: WorkspaceIdentity, tabId: string): string | null => {
    const session = this.activeSessionOf(ws)
    return session ? remoteTabLabel(session.cache, getWorktreeIdFromHostIdentity(ws), tabId) : null
  }

  readWorkspaceTabOverview = (ws: WorkspaceIdentity): WorkspaceTabOverviewEntry[] => {
    const session = this.activeSessionOf(ws)
    return session ? buildRemoteWorkspaceTabOverview(ws, session.cache) : []
  }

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
    if (!session || !this.transport) {
      return Promise.resolve({ ok: false, code: 'workspace_not_found' })
    }
    const serverCommand = translateOwnershipCommandForServer(session.cache, command)
    return serverCommand
      ? applyRemoteDirectCommand(session, this.transport, ws, serverCommand)
      : Promise.resolve({ ok: false, code: 'workspace_not_found' })
  }

  forgetEnvironment(environmentId: string, options?: { removeLastSeen?: boolean }): void {
    this.pureClientEnvs.delete(environmentId)
    this.refusedByEnv.delete(environmentId)
    const session = this.sessions.get(environmentId)
    if (session) {
      this.sessions.delete(environmentId)
      session.teardown()
    }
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
    if (snapshot.retired || snapshot.verification === 'blocked') {
      this.forgetEnvironment(environmentId, { removeLastSeen: snapshot.retired })
      return
    }
    const identity = statusIdentityOf(snapshot)
    const refused = this.refusedByEnv.get(environmentId)
    if (refused) {
      if (refused.identity === identity) {
        return
      }
      this.refusedByEnv.delete(environmentId)
    }
    const capable = hasRemoteClientCapability(snapshot)
    if (snapshot.verification === 'verified' && !capable) {
      this.forgetEnvironment(environmentId)
      this.partitions.onPureClientDowngraded(environmentId)
      return
    }
    if (
      capable &&
      (snapshot.verification === 'verified' || !this.pureClientEnvs.has(environmentId))
    ) {
      this.activatePureClient(snapshot, identity)
      return
    }
    if (snapshot.transport === 'ready') {
      this.sessions.get(environmentId)?.reconnectNowIfIdle()
    }
  }

  private activatePureClient(snapshot: RuntimeHostStatusSnapshot, identity: string): void {
    const { environmentId, pairingRevision, transport } = snapshot
    const prev = this.pureClientEnvs.get(environmentId)
    this.pureClientEnvs.set(environmentId, { pairingRevision, identity })
    this.partitions.onPureClientActivated(environmentId)
    const session = this.getOrCreateSession(environmentId, pairingRevision, identity)
    session.statusIdentity = identity
    if (prev && (prev.pairingRevision !== pairingRevision || prev.identity !== identity)) {
      if (transport === 'ready') {
        session.restart(pairingRevision, identity)
      } else {
        session.pairingRevision = pairingRevision
      }
    } else if (transport === 'ready') {
      session.reconnectNowIfIdle()
    }
  }

  private activeSessionOf(ws: WorkspaceIdentity): RemoteServerUpstreamSession | undefined {
    const envId = environmentIdOfWorkspace(ws)
    return envId && this.pureClientEnvs.has(envId) ? this.sessions.get(envId) : undefined
  }

  private getOrCreateSession(
    environmentId: string,
    pairingRevision: number,
    identity: string
  ): RemoteServerUpstreamSession {
    const existing = this.sessions.get(environmentId)
    if (existing) {
      return existing
    }
    const session = new RemoteServerUpstreamSession(environmentId, pairingRevision, identity, {
      getTransport: () => this.transport,
      isActive: () => this.pureClientEnvs.has(environmentId),
      shareForWindow: this.shareForWindow,
      logFailure: this.logFailure,
      onRefused: (code) => {
        this.refusedByEnv.set(environmentId, { identity: session.statusIdentity, code })
        this.pureClientEnvs.delete(environmentId)
        this.sessions.delete(environmentId)
        this.partitions.onPureClientDowngraded(environmentId)
      },
      onCommitted: () => this.notifyLayoutCommitted(environmentId)
    })
    this.sessions.set(environmentId, session)
    return session
  }

  private detachTransport(): void {
    this.detachStatus?.()
    this.detachStatus = null
    this.transport = null
    for (const environmentId of this.sessions.keys()) {
      this.forgetEnvironment(environmentId)
    }
    this.pureClientEnvs.clear()
    this.refusedByEnv.clear()
  }

  private notifyLayoutCommitted(environmentId: string): void {
    this.partitions.noteCacheCommit(environmentId, this.sessions.get(environmentId)?.cache)
    for (const listener of this.commitListeners) {
      try {
        listener(environmentId)
      } catch (error) {
        this.logFailure('remote commit listener', error)
      }
    }
  }
}
