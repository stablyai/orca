import type { Store } from '../persistence/loading-store/store'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  AgentSessionTransitionRecorder,
  type AgentSessionSink
} from '../stats/agent-session-transition-recorder'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import {
  isRemoteExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'

export type WakaTimeAgentWorkStore = Pick<Store, 'getRepos' | 'getFolderWorkspaces'> &
  Partial<Pick<Store, 'getProjects' | 'getProjectGroups'>>

const MAX_AGENT_KEEPALIVE_MS = 90_000
const MIN_AGENT_KEEPALIVE_MS = 30_000

type ActiveAgentSession = {
  paneKey: string
  project?: string
  projectFolder?: string
  isRemote: boolean
  environmentId?: string
}

function resolveEnvironmentIdFromHost(
  hostId: ExecutionHostId | null | undefined
): string | undefined {
  if (!hostId) {
    return undefined
  }
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime' ? parsed.environmentId : undefined
}

function pathBasename(folderPath: string | undefined): string | undefined {
  if (!folderPath) {
    return undefined
  }
  const trimmed = folderPath.trim().replace(/[\\/]+$/g, '')
  if (!trimmed) {
    return undefined
  }
  const leaf = trimmed.split(/[\\/]/).findLast(Boolean)?.trim()
  return leaf || undefined
}

export function resolveAgentWorktreeContext(
  store: WakaTimeAgentWorkStore,
  worktreeId: string | undefined
): Omit<ActiveAgentSession, 'paneKey'> {
  if (!worktreeId) {
    return { isRemote: false }
  }

  const physicalId = physicalWorkspaceOf(worktreeId)
  const hostFromIdentity = isWorktreeHostIdentity(physicalId)
    ? getExecutionHostIdFromWorktreeHostIdentity(physicalId)
    : undefined
  const bareId = isWorktreeHostIdentity(physicalId)
    ? getWorktreeIdFromHostIdentity(physicalId)
    : physicalId

  const parsedScope = parseWorkspaceKey(bareId)
  const folderId = parsedScope?.type === 'folder' ? parsedScope.folderWorkspaceId : bareId
  const folderWorkspaces = store.getFolderWorkspaces()
  const folderWorkspace =
    (hostFromIdentity
      ? folderWorkspaces.find(
          (ws) => ws.id === folderId && (ws.executionHostId ?? 'local') === hostFromIdentity
        )
      : undefined) ?? folderWorkspaces.find((ws) => ws.id === folderId)
  if (folderWorkspace) {
    const owningProject = folderWorkspace.projectId
      ? store.getProjects?.().find((item) => item.id === folderWorkspace.projectId)
      : undefined
    const owningGroup = folderWorkspace.projectGroupId
      ? store.getProjectGroups?.().find((item) => item.id === folderWorkspace.projectGroupId)
      : undefined
    const effectiveHostId = hostFromIdentity ?? folderWorkspace.executionHostId
    return {
      project:
        owningProject?.displayName ||
        folderWorkspace.name ||
        owningGroup?.name ||
        pathBasename(folderWorkspace.folderPath),
      projectFolder: folderWorkspace.folderPath,
      isRemote: Boolean(effectiveHostId && isRemoteExecutionHostId(effectiveHostId)),
      environmentId: resolveEnvironmentIdFromHost(effectiveHostId)
    }
  }

  const resolvedWorktreeId = parsedScope?.type === 'worktree' ? parsedScope.worktreeId : bareId
  const parsedWorktree = splitWorktreeIdForFilesystem(resolvedWorktreeId)
  if (parsedWorktree) {
    const repos = store.getRepos()
    const repo =
      (hostFromIdentity
        ? repos.find(
            (item) =>
              item.id === parsedWorktree.repoId &&
              (item.executionHostId ?? 'local') === hostFromIdentity
          )
        : undefined) ?? repos.find((item) => item.id === parsedWorktree.repoId)
    const effectiveHostId = hostFromIdentity ?? repo?.executionHostId
    const projectFolder = parsedWorktree.worktreePath || repo?.path
    return {
      project: repo?.displayName || pathBasename(projectFolder),
      projectFolder,
      isRemote: Boolean(effectiveHostId && isRemoteExecutionHostId(effectiveHostId)),
      environmentId: resolveEnvironmentIdFromHost(effectiveHostId)
    }
  }

  return {
    isRemote: Boolean(hostFromIdentity && isRemoteExecutionHostId(hostFromIdentity)),
    environmentId: resolveEnvironmentIdFromHost(hostFromIdentity)
  }
}

export class WakaTimeAgentWorkTracker {
  private readonly activeSessions = new Map<string, ActiveAgentSession>()
  private keepaliveTimer: ReturnType<typeof setTimeout> | null = null
  private unsubscribeStatus: (() => void) | null = null
  private unsubscribeClear: (() => void) | null = null

  constructor(
    private readonly options: {
      store: WakaTimeAgentWorkStore
      getKeepaliveIntervalMs: () => number
      isRemoteHostOwned: (environmentId: string) => boolean
      onEmitActivity: (event: WakaTimeActivityEvent) => void
      onAiTurnCompleted: (project?: string, projectFolder?: string) => void
      onActiveCountChanged: () => void
    }
  ) {}

  public start(): void {
    if (this.unsubscribeStatus) {
      return
    }
    const sink: AgentSessionSink = {
      onAgentStart: (paneKey, _at, _repoId, worktreeId) => {
        const ctx = resolveAgentWorktreeContext(this.options.store, worktreeId)
        // Skip only when the remote host owns WakaTime; otherwise retain local fallback.
        if (ctx.environmentId && this.options.isRemoteHostOwned(ctx.environmentId)) {
          return
        }
        const session: ActiveAgentSession = { paneKey, ...ctx }
        this.activeSessions.set(paneKey, session)
        this.emitForSession(session, true)
        this.scheduleNextKeepalive()
        this.options.onActiveCountChanged()
      },
      onAgentStop: (paneKey) => {
        const session = this.activeSessions.get(paneKey)
        if (!session) {
          return
        }
        this.activeSessions.delete(paneKey)
        this.emitForSession(session, true)
        this.options.onAiTurnCompleted(session.project, session.projectFolder)
        if (this.activeSessions.size === 0) {
          this.clearKeepaliveTimer()
        }
        this.options.onActiveCountChanged()
      }
    }

    const recorder = new AgentSessionTransitionRecorder(sink)
    this.unsubscribeStatus = agentHookServer.subscribeEnrichedStatus((event) =>
      recorder.onStatus(event)
    )
    this.unsubscribeClear = agentHookServer.subscribePaneStatusClear((clear) =>
      recorder.onCleared(clear)
    )
  }

  public get activeCount(): number {
    return this.activeSessions.size
  }

  public reconcileRemoteOwnership(): void {
    let removed = false
    for (const [paneKey, session] of this.activeSessions.entries()) {
      if (session.environmentId && this.options.isRemoteHostOwned(session.environmentId)) {
        this.activeSessions.delete(paneKey)
        removed = true
      }
    }
    if (!removed) {
      return
    }
    if (this.activeSessions.size === 0) {
      this.clearKeepaliveTimer()
    }
    this.options.onActiveCountChanged()
  }

  public dispose(): void {
    this.clearKeepaliveTimer()
    this.unsubscribeStatus?.()
    this.unsubscribeStatus = null
    this.unsubscribeClear?.()
    this.unsubscribeClear = null
    this.activeSessions.clear()
  }

  private emitForSession(session: ActiveAgentSession, isEdge: boolean): void {
    this.options.onEmitActivity({
      entity: session.project ? `Orca AI (${session.project})` : 'Orca AI Agent',
      entityType: 'app',
      category: 'coding',
      source: 'agent',
      isWrite: isEdge || undefined,
      isAiActivity: true,
      project: session.project,
      projectFolder: session.projectFolder,
      isRemote: session.isRemote
    })
  }

  private scheduleNextKeepalive(): void {
    if (this.keepaliveTimer || this.activeSessions.size === 0) {
      return
    }
    const delayMs = Math.max(
      MIN_AGENT_KEEPALIVE_MS,
      Math.min(MAX_AGENT_KEEPALIVE_MS, this.options.getKeepaliveIntervalMs())
    )
    this.keepaliveTimer = setTimeout(() => {
      this.keepaliveTimer = null
      if (this.activeSessions.size === 0) {
        return
      }
      for (const session of this.activeSessions.values()) {
        this.emitForSession(session, false)
      }
      this.scheduleNextKeepalive()
    }, delayMs)
  }

  private clearKeepaliveTimer(): void {
    if (this.keepaliveTimer) {
      clearTimeout(this.keepaliveTimer)
      this.keepaliveTimer = null
    }
  }
}
