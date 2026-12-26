import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalOrphanAdoptionRequest,
  RuntimeTerminalOrphanAdoptionResult
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { WorkerRecoveryDeps } from '../../orchestration/workers/worker-recovery-contract'
import { resolveTerminalSessionWorktreeId } from '../../workspaces/catalog/runtime-worktree-path-identity'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { PtyControllerInventory } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { adoptRuntimeTerminalOrphansFromInventory } from './runtime-terminal-orphan-adoption'

type AdoptionDeps = Pick<
  WorkerRecoveryDeps,
  'host' | 'records' | 'catalog' | 'ptyHost' | 'sessions' | 'tabs' | 'registry'
>

type AdoptionPorts = Parameters<typeof adoptRuntimeTerminalOrphansFromInventory>[0]['ports']
type SessionPort =
  | 'readSession'
  | 'getSession'
  | 'setSession'
  | 'flushSession'
  | 'hydrateSession'
  | 'notifySessionChanged'
  | 'getSnapshot'

/** Gives running terminals that no saved tab owns a tab in their workspace's saved session. */
export class TerminalOrphanAdoption {
  constructor(private readonly deps: AdoptionDeps) {}

  /** A client claims the terminals it names. */
  async adopt(
    request: RuntimeTerminalOrphanAdoptionRequest
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    if (request.claims.length === 0) {
      throw new Error('terminal_orphan_claims_required')
    }
    const { catalog, ptyHost, registry } = this.deps
    const workspace = await catalog.resolveTerminalWorkspaceLaunchScope(request.worktree)
    return ptyHost.terminalLeases.run(workspace.id, async () => {
      const resolved = workspace.folderWorkspace
        ? catalog.folderWorkspaceToResolvedWorktree(workspace.folderWorkspace)
        : await catalog.resolveGitWorktreeSelector(`id:${workspace.id}`)
      const inventory = await registry().refreshRecordsWithInventory(
        [resolved],
        workspace.id,
        undefined,
        workspace.connectionId ?? null
      )
      if (!inventory) {
        throw new Error('terminal_liveness_unavailable')
      }
      return this.adoptUnderLease(request, workspace, inventory, 'client')
    })
  }

  /** The caller holds the workspace's terminal lease and read the inventory under it. */
  async adoptUnderLease(
    request: RuntimeTerminalOrphanAdoptionRequest,
    workspace: TerminalWorkspaceLaunchScope,
    inventory: PtyControllerInventory,
    claimant: 'client' | 'host' = 'host'
  ): Promise<RuntimeTerminalOrphanAdoptionResult> {
    const { host, sessions } = this.deps
    const { store } = host
    if (
      !store?.parts?.sessionSnapshots?.setWorkspaceSession ||
      (!store.flushPendingOrThrowAsync && !store.flushOrThrow)
    ) {
      throw new Error('workspace_session_unavailable')
    }
    this.readSession(workspace.id)
    const runDurableMutation = store.runDurableMutation?.bind(store)
    const worktreeWslDistro = this.readWslDistro(workspace)
    return adoptRuntimeTerminalOrphansFromInventory({
      hostId: sessions.workspaceSessions.getHostId(workspace.id),
      request,
      workspace,
      inventory,
      repoId: getRepoIdFromWorktreeId(workspace.id),
      worktreeWslDistro,
      ports: {
        ...this.terminalPorts(claimant),
        ...this.sessionPorts(workspace.id),
        ...(runDurableMutation ? { runDurableMutation } : {})
      }
    })
  }

  private terminalPorts(
    claimant: 'client' | 'host'
  ): Omit<AdoptionPorts, SessionPort | 'runDurableMutation'> {
    const { records, tabs, registry } = this.deps
    const recordSurface = (pty: RuntimePtyWorktreeRecord): void => {
      recordPtySurface(records.terminalIdentity, pty)
      if (claimant === 'client') {
        registry().restoreClientSessionOwnership(pty)
      }
    }
    return {
      getPty: (handle) => records.getLivePtyForHandle(handle)?.pty ?? null,
      paneOf: (pty) => records.paneOfPty(pty),
      getLeaves: (ptyId) => records.getLeavesForPty(ptyId),
      getLeaf: (tabId, leafId) => records.leaves.get(records.getLeafKey(tabId, leafId)),
      getDisplayTitle: (pty) => getLatestPtyTitle(records.terminalTitles.ptyDisplayRecord(pty)),
      getMobileSnapshots: () => tabs.mobileSessionTabsByWorktree.values(),
      replayPersistedSurface: recordSurface,
      recordAdoptedSurface: (pty) => {
        recordSurface(pty)
        records.followExportedPaneKeys()
      }
    }
  }

  private sessionPorts(workspaceId: string): Pick<AdoptionPorts, SessionPort> {
    const { sessions, tabs } = this.deps
    return {
      readSession: () => this.readSession(workspaceId),
      getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      setSession: (worktreeId, next) => sessions.setWorkspaceSessionForWorktree(worktreeId, next),
      flushSession: () => sessions.workspaceSessions.flushOrThrow(),
      hydrateSession: (worktreeId) => {
        tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
          force: true,
          allowAttachedWindow: true,
          onlyRuntimeOwnedTerminals: true
        })
        tabs.pairedRendererTerminals.restoreLive(worktreeId, { notify: false })
      },
      notifySessionChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId),
      getSnapshot: async (worktreeId) => await this.readTabs(worktreeId)
    }
  }

  private readSession(workspaceId: string) {
    const { records, sessions } = this.deps
    const session = sessions.getWorkspaceSessionForWorktree(workspaceId)
    if (!session) {
      throw new Error('workspace_session_unavailable')
    }
    const sessionWorktreeId = resolveTerminalSessionWorktreeId(session, workspaceId)
    if (!sessionWorktreeId) {
      throw new Error('terminal_orphan_competing_owner')
    }
    return {
      session,
      sessionWorktreeId,
      currentRevision: records.getTerminalTopologyRevision(workspaceId)
    }
  }

  private readWslDistro({ connectionId, repo }: TerminalWorkspaceLaunchScope): string | null {
    if (connectionId || !repo) {
      return null
    }
    try {
      return (
        getLocalProjectWorktreeGitOptions(this.deps.host.requireStore(), repo).wslDistro ?? null
      )
    } catch {
      throw new Error('terminal_orphan_owner_mismatch')
    }
  }

  private async readTabs(worktreeId: string): Promise<RuntimeMobileSessionTabsResult> {
    const { tabs } = this.deps
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    tabs.pairedRendererTerminals.restoreLive(worktreeId)
    return await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: false
    })
  }
}
