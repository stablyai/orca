// Coordinates one upstream layout.subscribe per layout.remoteClient.v1 paired server in desktop main.
// Fans out window-scoped frames via RemoteServerWindowFanout and backs splitWorkspaceLayoutPort from memory.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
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

export type {
  RemoteLayoutUpstreamCallbacks,
  RemoteServerLayoutTransport,
  RemoteSplitWorkspaceLayouts
} from './remote-server-layout-types'

export class RemoteServerLayoutManager implements RemoteSplitWorkspaceLayouts {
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

  isPureClientEnvironment(environmentId: string): boolean {
    return this.pureClientEnvs.has(environmentId)
  }

  isPureClientHost(hostId: ExecutionHostId): boolean {
    const envId = environmentIdOfHost(hostId)
    return envId !== null && this.pureClientEnvs.has(envId)
  }

  cacheFor(environmentId: string): RemoteServerLayoutCache | undefined {
    return this.sessions.get(environmentId)?.cache
  }

  onLayoutCommitted(listener: (environmentId: string) => void): () => void {
    this.commitListeners.add(listener)
    return () => {
      this.commitListeners.delete(listener)
    }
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
      return { unsubscribe: () => {} }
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
      return { unsubscribe: () => {} }
    }
    const active = this.pureClientEnvs.get(options.environmentId)
    if (!active) {
      options.emit({ type: 'end' })
      return { unsubscribe: () => {} }
    }
    const session = this.getOrCreateSession(
      options.environmentId,
      active.pairingRevision,
      active.identity
    )
    const sub = session.fanout.subscribe({
      subscriptionId: options.subscriptionId,
      windowKey: options.windowKey,
      wanted: options.wanted,
      emit: options.emit,
      onRefused: options.onRefused
    })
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

  readWorkspace(ws: WorkspaceIdentity): WorkspaceLayout | undefined {
    const session = this.activeSessionOf(ws)
    return session?.cache.desktopLayout(getWorktreeIdFromHostIdentity(ws))?.layout
  }

  hasLayoutPartition(ws: WorkspaceIdentity): boolean {
    const session = this.activeSessionOf(ws)
    return Boolean(session && session.cache.hadLiveSnapshot)
  }

  tabLabel(ws: WorkspaceIdentity, tabId: string): string | null {
    const session = this.activeSessionOf(ws)
    return session ? remoteTabLabel(session.cache, getWorktreeIdFromHostIdentity(ws), tabId) : null
  }

  readWorkspaceTabOverview(ws: WorkspaceIdentity): WorkspaceTabOverviewEntry[] {
    const session = this.activeSessionOf(ws)
    return session ? buildRemoteWorkspaceTabOverview(ws, session.cache) : []
  }

  async applyInCommit(
    ws: WorkspaceIdentity,
    command: GroupLayoutCommand,
    commit: (result: LayoutCommandResult, workspace: WorkspaceLayout | undefined) => boolean
  ): Promise<LayoutApplyReply> {
    const session = this.activeSessionOf(ws)
    if (!session || !this.transport) {
      return { ok: false, code: 'workspace_not_found' }
    }
    return applyRemoteOwnershipCommand(session, this.transport, ws, command, commit)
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

  forgetEnvironment(environmentId: string): void {
    this.pureClientEnvs.delete(environmentId)
    this.refusedByEnv.delete(environmentId)
    const session = this.sessions.get(environmentId)
    if (session) {
      this.sessions.delete(environmentId)
      session.teardown()
    }
  }

  dispose(): void {
    this.detachTransport()
    this.commitListeners.clear()
  }

  handleStatus(snapshot: RuntimeHostStatusSnapshot): void {
    const { environmentId } = snapshot
    if (snapshot.retired || snapshot.verification === 'blocked') {
      this.forgetEnvironment(environmentId)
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
    if (snapshot.verification === 'verified') {
      if (!hasRemoteClientCapability(snapshot)) {
        this.forgetEnvironment(environmentId)
        return
      }
      this.activatePureClient(environmentId, snapshot.pairingRevision, identity, snapshot.transport)
      return
    }
    if (!this.pureClientEnvs.has(environmentId) && hasRemoteClientCapability(snapshot)) {
      this.activatePureClient(environmentId, snapshot.pairingRevision, identity, snapshot.transport)
      return
    }
    if (snapshot.transport === 'ready') {
      this.sessions.get(environmentId)?.reconnectNowIfIdle()
    }
  }

  private activatePureClient(
    environmentId: string,
    pairingRevision: number,
    identity: string,
    transportState: RuntimeHostStatusSnapshot['transport']
  ): void {
    const prev = this.pureClientEnvs.get(environmentId)
    this.pureClientEnvs.set(environmentId, { pairingRevision, identity })
    const session = this.getOrCreateSession(environmentId, pairingRevision, identity)
    session.statusIdentity = identity
    if (prev && (prev.pairingRevision !== pairingRevision || prev.identity !== identity)) {
      if (transportState === 'ready') {
        session.restart(pairingRevision, identity)
      } else {
        session.pairingRevision = pairingRevision
      }
    } else if (transportState === 'ready') {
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
    let session = this.sessions.get(environmentId)
    if (!session) {
      session = new RemoteServerUpstreamSession(environmentId, pairingRevision, identity, {
        getTransport: () => this.transport,
        isActive: () => this.pureClientEnvs.has(environmentId),
        shareForWindow: this.shareForWindow,
        logFailure: this.logFailure,
        onRefused: (code) => {
          this.refusedByEnv.set(environmentId, { identity: session!.statusIdentity, code })
          this.pureClientEnvs.delete(environmentId)
          this.sessions.delete(environmentId)
        },
        onCommitted: () => this.notifyLayoutCommitted(environmentId)
      })
      this.sessions.set(environmentId, session)
    }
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
    for (const listener of this.commitListeners) {
      try {
        listener(environmentId)
      } catch (error) {
        this.logFailure('remote commit listener', error)
      }
    }
  }
}
