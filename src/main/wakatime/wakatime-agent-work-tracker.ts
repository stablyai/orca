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
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'

export type WakaTimeAgentWorkStore = Pick<Store, 'getRepos' | 'getFolderWorkspaces'>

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

function resolveAgentWorktreeContext(
  store: WakaTimeAgentWorkStore,
  worktreeId: string | undefined
): Omit<ActiveAgentSession, 'paneKey'> {
  if (!worktreeId) {
    return { isRemote: false }
  }

  const parsedScope = parseWorkspaceKey(worktreeId)
  const folderId = parsedScope?.type === 'folder' ? parsedScope.folderWorkspaceId : worktreeId
  const folderWorkspace = store.getFolderWorkspaces().find((ws) => ws.id === folderId)
  if (folderWorkspace) {
    return {
      project: folderWorkspace.name,
      projectFolder: folderWorkspace.folderPath,
      isRemote: Boolean(
        folderWorkspace.executionHostId && isRemoteExecutionHostId(folderWorkspace.executionHostId)
      ),
      environmentId: resolveEnvironmentIdFromHost(folderWorkspace.executionHostId)
    }
  }

  const separatorIndex = worktreeId.indexOf('::')
  if (separatorIndex !== -1) {
    const repoId = worktreeId.slice(0, separatorIndex)
    const worktreePath = worktreeId.slice(separatorIndex + 2)
    const repo = store.getRepos().find((item) => item.id === repoId)
    return {
      project: repo?.displayName,
      projectFolder: worktreePath || repo?.path,
      isRemote: Boolean(repo?.executionHostId && isRemoteExecutionHostId(repo.executionHostId)),
      environmentId: resolveEnvironmentIdFromHost(repo?.executionHostId)
    }
  }

  return { isRemote: false }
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
