// Coordinates one upstream layout.subscribe per layout.remoteClient.v1 paired server in desktop main.
// Fans out window-scoped frames via RemoteServerWindowFanout and backs splitWorkspaceLayoutPort from memory.

import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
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
  buildRemoteWorkspaceTabOverview,
  remoteTabLabel,
  translateOwnershipCommandForServer,
  translateServerResultForDesktop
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

const APPLY_SEQ_WAIT_TIMEOUT_MS = 5_000

function hasRemoteClientCapability(snapshot: RuntimeHostStatusSnapshot): boolean {
  if (snapshot.retired || snapshot.verification === 'blocked') {
    return false
  }
  const caps = snapshot.status?.capabilities
  return (
    Array.isArray(caps) &&
    caps.includes(LAYOUT_INTENTS_RUNTIME_CAPABILITY) &&
    caps.includes(LAYOUT_REMOTE_CLIENT_CAPABILITY)
  )
}

function environmentIdOfHost(hostId: ExecutionHostId | null | undefined): string | null {
  const parsed = hostId ? parseExecutionHostId(hostId) : null
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

function environmentIdOfWorkspace(ws: WorkspaceIdentity): string | null {
  return environmentIdOfHost(getExecutionHostIdFromWorktreeHostIdentity(ws))
}

export class RemoteServerLayoutManager implements RemoteSplitWorkspaceLayouts {
  private readonly sessions = new Map<string, RemoteServerUpstreamSession>()
  private readonly pureClientEnvs = new Map<string, number>()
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
    const pairingRevision = this.pureClientEnvs.get(options.environmentId)
    if (pairingRevision === undefined) {
      options.emit({ type: 'end' })
      return { unsubscribe: () => {} }
    }
    const session = this.getOrCreateSession(options.environmentId, pairingRevision)
    const sub = session.fanout.subscribe({
      subscriptionId: options.subscriptionId,
      windowKey: options.windowKey,
      wanted: options.wanted,
      emit: options.emit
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
    return Boolean(session && session.cache.hadLiveSnapshot && !session.cache.lastSeenOnly)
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
    const serverCommand = translateOwnershipCommandForServer(session.cache, command)
    if (!serverCommand) {
      return { ok: false, code: 'workspace_not_found' }
    }
    const reply = await this.transport.applyLayout(session.environmentId, serverCommand)
    if (!reply) {
      return { ok: false, code: 'group_set_changed' }
    }
    if (!reply.ok) {
      return reply
    }
    if (reply.frameSeq !== undefined) {
      await session.waitForSeq(reply.frameSeq, APPLY_SEQ_WAIT_TIMEOUT_MS)
    }
    const workspaceKey = getWorktreeIdFromHostIdentity(ws)
    const desktopResult = translateServerResultForDesktop(session.cache, workspaceKey, reply.result)
    const updatedLayout = session.cache.desktopLayout(workspaceKey)?.layout
    if (commit(desktopResult, updatedLayout)) {
      session.fanout.publishOwnerChange([ws])
      return { ...reply, result: desktopResult }
    }
    return { ok: false, code: 'group_set_changed' }
  }

  forgetEnvironment(environmentId: string): void {
    this.pureClientEnvs.delete(environmentId)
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
    if (snapshot.verification === 'verified') {
      if (!hasRemoteClientCapability(snapshot)) {
        this.forgetEnvironment(environmentId)
        return
      }
      const prevRevision = this.pureClientEnvs.get(environmentId)
      this.pureClientEnvs.set(environmentId, snapshot.pairingRevision)
      const session = this.sessions.get(environmentId)
      if (!session) {
        return
      }
      if (prevRevision !== undefined && prevRevision !== snapshot.pairingRevision) {
        session.restart(snapshot.pairingRevision)
      } else if (snapshot.transport === 'ready') {
        session.reconnectNowIfIdle()
      }
      return
    }
    if (!this.pureClientEnvs.has(environmentId) && hasRemoteClientCapability(snapshot)) {
      this.pureClientEnvs.set(environmentId, snapshot.pairingRevision)
    }
    if (snapshot.transport === 'ready') {
      this.sessions.get(environmentId)?.reconnectNowIfIdle()
    }
  }

  private activeSessionOf(ws: WorkspaceIdentity): RemoteServerUpstreamSession | undefined {
    const envId = environmentIdOfWorkspace(ws)
    return envId && this.pureClientEnvs.has(envId) ? this.sessions.get(envId) : undefined
  }

  private getOrCreateSession(
    environmentId: string,
    pairingRevision: number
  ): RemoteServerUpstreamSession {
    let session = this.sessions.get(environmentId)
    if (!session) {
      session = new RemoteServerUpstreamSession(environmentId, pairingRevision, {
        getTransport: () => this.transport,
        isActive: () => this.pureClientEnvs.has(environmentId),
        shareForWindow: this.shareForWindow,
        logFailure: this.logFailure,
        onRefused: () => {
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
