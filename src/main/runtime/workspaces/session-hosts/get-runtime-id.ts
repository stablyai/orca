import { crewWorkspaceNames } from '../../orchestration/crew/crew-workspace-names'
import { isDeepStrictEqual } from 'node:util'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { resolveWorktreeMetaOwner } from '../../../persistence/host-qualified-worktree-meta'
import { TerminalListHostScope } from '../../terminal/query/terminal-list-host-scope'
import type { RuntimeWorkspaceSelectors } from '../workspace-selectors'

export abstract class OrcaRuntimeWithGetRuntimeId extends TerminalListHostScope {
  protected abstract buildResolvedWorktreeForHost(
    ...args: Parameters<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>
  ): ReturnType<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>

  getRuntimeId(): string {
    return this.runtimeId
  }

  getStartedAt(): number {
    return this.startedAt
  }

  protected tryGetWorkspaceSessionHostIdForWorktree(
    worktreeId: string
  ): WorkspaceSessionPartitionId | null {
    return this.workspaceSessions.tryGetHostId(worktreeId)
  }

  /** The machine a workspace's terminals run on, which a session partition is not always. */
  protected tryGetExecutionHostIdForWorktree(worktreeId: string): ExecutionHostId | null {
    const partition = this.workspaceSessions.tryGetHostId(worktreeId)
    return partition && executionHostOfPartition(partition)
  }

  protected getWorkspaceSessionHostIdForWorktree(worktreeId: string): WorkspaceSessionPartitionId {
    return this.workspaceSessions.getHostId(worktreeId)
  }

  // Why by tab: one worktree's tabs can be split across local and runtime partitions (#18202).
  protected getWorkspaceSessionHostIdsForTab(
    worktreeId: string,
    tabId: string
  ): WorkspaceSessionPartitionId[] {
    return this.workspaceSessions.getHostIdsForTab(worktreeId, tabId)
  }

  protected getWorkspaceSessionHostIdForTab(
    worktreeId: string,
    tabId: string
  ): WorkspaceSessionPartitionId {
    return (
      this.workspaceSessions.getHostIdsForTab(worktreeId, tabId)[0] ??
      this.workspaceSessions.getHostId(worktreeId)
    )
  }

  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.get(worktreeId)
  }

  protected getOwnWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null {
    return this.workspaceSessions.getOwnPartition(worktreeId)
  }

  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void {
    // Only a mounted crew reads names, and a write changes only this worktree's partition.
    const watched = this.crewChanges.hasListeners()
    // A crew kept with nobody reading refreshes names on its next read instead of comparing every write.
    const compared = watched && this.crewChanges.hasActiveListeners()
    const scope = { worktreeId }
    const before = compared
      ? crewWorkspaceNames(this.workspaceSessions.get(worktreeId), scope)
      : null
    this.workspaceSessions.setForWorktree(worktreeId, session)
    if (
      watched &&
      (!compared ||
        !isDeepStrictEqual(
          before,
          crewWorkspaceNames(this.workspaceSessions.get(worktreeId), scope)
        ))
    ) {
      this.crewChanges.notify(new Set(['names']))
    }
  }

  /** This host's own saved sleeping-agent records, folder workspaces included: terminal agent
   *  ids name conversations on this host only, so no other partition or workspace is visited. */
  readLocalSleepingAgentSessions(): Readonly<Record<string, SleepingAgentSessionRecord>> {
    return (
      this.store?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.sleepingAgentSessionsByPaneKey ??
      {}
    )
  }

  /** One place's labels as `agent list` shows them, from that host's records by key: its row in
   *  the published catalog, else its own repo and metadata. Never another host's same-id
   *  workspace, and never a scan of every workspace or repo. */
  getWorkspaceLabel(
    worktreeId: string,
    hostId: ExecutionHostId
  ): { workspace: string; repo?: string } | null {
    const folder = parseWorkspaceKey(worktreeId)
    if (folder?.type === 'folder') {
      const name = this.store?.getFolderWorkspace?.(folder.folderWorkspaceId)?.name
      return name ? { workspace: name } : null
    }
    const worktree =
      this.resolvedWorktrees.lookup(hostId, worktreeId) ??
      this.buildResolvedWorktreeForHost(worktreeId, hostId)
    if (!worktree?.displayName) {
      return null
    }
    const repo = this.store?.getRepoForHost?.(worktree.repoId, hostId)
    return { workspace: worktree.displayName, repo: repo?.displayName ?? worktree.repoId }
  }

  getFolderWorkspacePath(folderWorkspaceId: string): string | undefined {
    return this.store?.getFolderWorkspace?.(folderWorkspaceId)?.folderPath
  }

  /** The TaskFolder directory a workspace's terminals start in, from the given host's metadata, else
   *  from its owner host's: a repo registered on two hosts has no single owner. */
  getWorkspaceTaskFolderRoot(worktreeId: string, hostId?: ExecutionHostId): string | undefined {
    if (!this.store) {
      return undefined
    }
    const owner = resolveWorktreeMetaOwner(this.store, worktreeId)?.hostId
    const host = hostId ?? owner
    const meta = host && this.store.peekWorktreeMetaForHost?.(worktreeId, host)
    // A read never stamps; an unstamped legacy row belongs to its resolved owner alone.
    return meta && (meta.hostId || host === owner) ? meta.taskFolderRoot : undefined
  }

  protected getKnownWorkspaceSessionWorktreeIds(): Set<string> {
    return this.workspaceSessions.getKnownWorktreeIds()
  }

  protected getWorkspaceSessionHydrationTargets(
    includeAllPersistedWorktrees: boolean
  ): Map<string, WorkspaceSessionState> {
    return this.workspaceSessions.getHydrationTargets(includeAllPersistedWorktrees)
  }
}
