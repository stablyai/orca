import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { structuredAgentCreateSupportAt } from '../../agent-session/launch/structured-agent-create-support-at'
import type { RuntimeAutomationTarget } from '../../integrations/automations/runtime-automation-target'
import { prepareStructuredWorkspaceAuthority } from './structured-workspace-authority'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { OrcaRuntimeWithStructuredSessionAccountHome } from './structured-session-account-home'
import {
  isNativeLocalLocation,
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  isFloatingWorkspaceId,
  isFloatingWorkspaceSelector
} from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { resolveWorktreeHostRouting } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import type { OrcaRuntimeWithTransitionGraphReloadToTerminalState } from '../../session-graph/session-graph-authority'
import type { RuntimeWorkspaceCatalog } from '../../workspaces/catalog/workspace-catalog'
import type { RuntimeWorkspaceSelectors } from '../../workspaces/workspace-selectors'
import type { Repo } from '../../../../shared/repository/repo-types'
import { rowlessWslMovedProjectForWorkspace } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  assertPersistedAgentSessionStoreWritable,
  isNewerOrcaChatRefusal,
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore,
  priorWorkspaceIdsOfProject,
  reconcileMigratedFolderSessionsAtStartup
} from './migrated-folder-workspace-rekey'
import type { NotificationAttentionAcknowledgement } from '../../../../shared/notifications/notification-settings-types'

function workspaceIdOfSelector(selector: string): string {
  return selector.startsWith('id:') ? selector.slice('id:'.length) : selector
}

export abstract class StructuredSessionWorkspaceScope extends OrcaRuntimeWithStructuredSessionAccountHome {
  protected abstract resolveFolderWorkspaceSelector(
    ...args: Parameters<
      OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceSelector']
    >
  ): ReturnType<
    OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceSelector']
  >

  protected abstract buildResolvedWorktreeFromId(
    ...args: Parameters<RuntimeWorkspaceSelectors['buildResolvedWorktreeFromId']>
  ): ReturnType<RuntimeWorkspaceSelectors['buildResolvedWorktreeFromId']>

  protected abstract buildResolvedWorktreeForHost(
    ...args: Parameters<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>
  ): ReturnType<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>

  protected abstract selectReposBySelector(
    ...args: Parameters<RuntimeWorkspaceSelectors['selectReposBySelector']>
  ): ReturnType<RuntimeWorkspaceSelectors['selectReposBySelector']>

  protected abstract listRepoWorktreesForResolution(
    ...args: Parameters<RuntimeWorkspaceCatalog['listRepoWorktreesForResolution']>
  ): ReturnType<RuntimeWorkspaceCatalog['listRepoWorktreesForResolution']>

  protected abstract hasPersistedStructuredAgentSessionStore(): boolean

  prepareStructuredAgentSessionRevealWorkspace(location: AgentSessionExecutionLocation) {
    return prepareStructuredWorkspaceAuthority(this.requireStore(), location, (repo) =>
      this.listRepoWorktreesForResolution(repo)
    )
  }

  async prepareWorkspaceAttentionAcknowledgement(
    worktreeSelector: string
  ): Promise<NotificationAttentionAcknowledgement> {
    const worktree = await this.resolveStructuredAgentSessionLocation(worktreeSelector)
    const host = getStructuredAgentSessionHost()
    const reads = host
      ? await host.attentionReads.workspace(worktree)
      : await (await this.openAgentSessionRecordStore()).workspaceAttentionReads(worktree)
    return { worktree, reads }
  }

  /** This host's native-chat sessions of one workspace, matched on host, distro, id and kind. */
  async listWorkspaceStructuredSessions(worktreeId: string) {
    const location = await this.resolveStructuredAgentSessionLocation(`id:${worktreeId}`)
    return (await this.openAgentSessionRecordStore()).listWorkspaceSessions(location)
  }

  /** With `movingRepoId`, a newer Orca's chats refuse only a project they could belong to. */
  assertAgentSessionStoreWritable(movingRepoId?: string): Promise<void> {
    return assertPersistedAgentSessionStoreWritable(
      () => this.hasPersistedStructuredAgentSessionStore(),
      () => this.openAgentSessionRecordStore(),
      movingRepoId === undefined
        ? undefined
        : (error) => this.newerOrcaChatsExcludeProject(error, movingRepoId)
    )
  }

  protected async newerOrcaChatsExcludeProject(error: unknown, repoId: string): Promise<boolean> {
    if (!this.store || !isNewerOrcaChatRefusal(error)) {
      return false
    }
    const { savedChatsExcludeProject } =
      await import('../../agent-session/records/agent-session-project-chat-proof')
    const priorIds = priorWorkspaceIdsOfProject(this.store, repoId)
    return savedChatsExcludeProject(getProfileUserDataPath(), repoId, priorIds)
  }

  migrateClientSessionTabSelections(worktreeIds: readonly (readonly [string, string])[]): void {
    this.clientSessionTabSelections.migrateWorktrees(worktreeIds)
  }

  reconcileMigratedFolderWorkspaceSessions(): Promise<void> {
    return this.store
      ? reconcileMigratedFolderSessionsAtStartup(this.store, (pairs) =>
          this.rekeyMigratedWorkspaceSessions(pairs)
        )
      : Promise.resolve()
  }

  async rekeyMigratedWorkspaceSessions(
    worktreeIds: readonly (readonly [string, string])[]
  ): Promise<{ incomplete: boolean }> {
    if (worktreeIds.length === 0) {
      return { incomplete: false }
    }
    this.clientSessionTabSelections.migrateWorktrees(worktreeIds)
    const opened = peekActiveAgentSessionRecordStore()
    if (!opened && !this.hasPersistedStructuredAgentSessionStore()) {
      return { incomplete: false }
    }
    return commitWorkspaceSessionRekeys(
      opened ?? (await this.openAgentSessionRecordStore()),
      worktreeIds,
      (toWorkspaceId) => {
        const worktree =
          this.buildResolvedWorktreeForHost(toWorkspaceId, LOCAL_EXECUTION_HOST_ID) ??
          this.buildResolvedWorktreeFromId(toWorkspaceId)
        return worktree
          ? this.structuredAgentSessionLocationForTarget(
              this.runtimeFileTargetForWorktree(worktree)
            )
          : null
      }
    )
  }

  protected async resolveStructuredAgentSessionLocation(
    worktreeSelector: string
  ): Promise<AgentSessionExecutionLocation> {
    let target: Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveRuntimeFileTarget']>>
    try {
      target = await this.resolveRuntimeFileTarget(worktreeSelector)
    } catch (error) {
      // Only what no row resolves: a host twin's same-id workspace keeps resolving to its host.
      const moved = this.rowlessMovedSessionLocation(worktreeSelector)
      if (moved) {
        return moved
      }
      throw error
    }
    return this.structuredAgentSessionLocationForTarget(target)
  }

  /** Whether a selector names a moved project's workspace whose retained row is gone. */
  isRowlessWslMovedWorkspace(selector: string): boolean {
    return rowlessWslMovedProjectForWorkspace(this.store, workspaceIdOfSelector(selector)) !== null
  }

  /** A moved chat's location once its retained row is gone, derived as that row derived it. */
  private rowlessMovedSessionLocation(selector: string): AgentSessionExecutionLocation | null {
    const workspaceId = workspaceIdOfSelector(selector)
    const project = rowlessWslMovedProjectForWorkspace(this.store, workspaceId)
    // A folder key carries no path, so any row of that id (the host's twin) owns the selector.
    const twin =
      project?.kind === 'folder' &&
      (this.store?.getFolderWorkspaces?.() ?? []).some((row) => row.id === project.id)
    if (!project || twin) {
      return null
    }
    const { id, displayName, path } = project
    const worktreePath = splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
    return this.structuredAgentSessionLocationOf(
      project.kind === 'folder'
        ? {
            repo: null,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId,
            workspacePath: path,
            folderWorkspace: true
          }
        : {
            // The retained row as the record keeps it: a local repo at its pre-move path.
            repo: { id, displayName, path, badgeColor: '', addedAt: 0 },
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            workspaceId,
            workspacePath: worktreePath ?? path,
            folderWorkspace: false
          }
    )
  }

  protected structuredAgentSessionLocationForTarget(
    target: Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveRuntimeFileTarget']>>
  ) {
    const routing = resolveWorktreeHostRouting(this.store?.getRepos() ?? [], target.worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const folderScope = parseWorkspaceKey(target.worktree.id)
    // The floating workspace is a plain directory with no repo git options, which is exactly what
    // `folder` denotes here — it describes how Orca manages the place, not whether git is in it.
    const folderWorkspace =
      folderScope?.type === 'folder' || isFloatingWorkspaceId(target.worktree.id)
    return this.structuredAgentSessionLocationOf({
      repo: routing.kind === 'resolved' ? routing.repo : null,
      executionHostId: target.executionHostId,
      workspaceId: target.worktree.id,
      workspacePath: target.worktree.path,
      folderWorkspace
    })
  }

  protected structuredAgentSessionLocationForRepo(
    repo: Repo,
    workspace?: {
      id: string
      path: string
      hostId?: AgentSessionExecutionLocation['executionHostId']
    } | null
  ) {
    return this.structuredAgentSessionLocationOf({
      repo,
      executionHostId: workspace?.hostId ?? getRepoExecutionHostId(repo),
      workspaceId: workspace?.id ?? '',
      workspacePath: workspace?.path ?? repo.path,
      folderWorkspace: workspace ? parseWorkspaceKey(workspace.id)?.type === 'folder' : false
    })
  }

  async supportsAutomationChat(
    { repo, workspace }: RuntimeAutomationTarget,
    agent: string
  ): Promise<boolean> {
    if (!repo) {
      return false
    }
    const support = await structuredAgentCreateSupportAt({
      agent,
      runtime: this,
      location: this.structuredAgentSessionLocationForRepo(repo, workspace),
      workspacePath: async () => workspace?.path ?? repo.path,
      accountHome: () => this.resolveStructuredAgentAccountHome(agent, 'read'),
      requireInstalledChatProgram: true
    })
    return support.supported
  }

  private structuredAgentSessionLocationOf(place: {
    repo: Repo | null
    executionHostId: AgentSessionExecutionLocation['executionHostId']
    workspaceId: string
    workspacePath: string
    folderWorkspace: boolean
  }): AgentSessionExecutionLocation {
    const { repo, folderWorkspace } = place
    // WSL routing describes *this* machine; no remote or runtime host may inherit
    // it. Both branches key on executionHostId: the target no longer carries a
    // connectionId, which used to spell remote, unresolved and local alike.
    const isLocalHost = place.executionHostId === LOCAL_EXECUTION_HOST_ID
    const configuredWslDistro =
      repo && isLocalHost
        ? (getLocalProjectWorktreeGitOptions(this.requireStore(), repo).wslDistro ?? null)
        : null
    // Folder workspaces have no repo Git options, so a WSL UNC path is the only
    // durable signal that native Windows structured Codex cannot safely use it.
    const wslDistro =
      configuredWslDistro ??
      (folderWorkspace && isLocalHost
        ? (parseWslUncPath(place.workspacePath)?.distro ?? null)
        : null)
    return {
      executionHostId: place.executionHostId,
      wslDistro,
      workspaceId: place.workspaceId,
      workspaceKind: folderWorkspace ? ('folder' as const) : ('git-worktree' as const)
    }
  }

  /** The one workspace a catalog read names, derived from its selector and the repo rows without
   *  listing worktrees: a model picker's cost must not grow with the fleet. */
  private structuredAgentCatalogTarget(selector: string) {
    const folder = this.resolveFolderWorkspaceSelector(selector)
    if (folder) {
      return {
        worktree: this.folderWorkspaceToResolvedWorktree(folder),
        executionHostId: getConnectionExecutionHostId(
          this.resolveFolderWorkspaceConnectionId(folder)
        )
      }
    }
    let worktreeId = this.getValidatedExplicitWorktreeIdSelector(selector)
    if (selector.startsWith('path:')) {
      const repos = this.selectReposBySelector(selector)
      // The same path on two hosts names no one workspace.
      if (new Set(repos.map(getRepoExecutionHostId)).size !== 1) {
        return null
      }
      worktreeId = composeWorktreeId(repos[0].id, repos[0].path)
    } else if (!worktreeId && splitWorktreeIdForFilesystem(selector)) {
      worktreeId = selector
    }
    const worktree = worktreeId ? this.buildResolvedWorktreeFromId(worktreeId) : null
    return worktree ? this.runtimeFileTargetForWorktree(worktree) : null
  }

  /** The folder a model catalog read may inspect for project settings; null when the selected
   *  workspace is not a native local directory or names no single workspace. */
  async resolveStructuredAgentCatalogWorkspacePath(selector: string): Promise<string | null> {
    try {
      const target = isFloatingWorkspaceSelector(selector)
        ? await this.resolveRuntimeFileTarget(selector)
        : this.structuredAgentCatalogTarget(selector)
      return target && isNativeLocalLocation(this.structuredAgentSessionLocationForTarget(target))
        ? target.worktree.path
        : null
    } catch {
      return null
    }
  }

  /** Where a structured chat here would run, from the same target as its location. */
  async resolveStructuredAgentSessionLocalWorkspacePath(worktreeSelector: string) {
    const target = await this.resolveRuntimeFileTarget(worktreeSelector)
    return isNativeLocalLocation(this.structuredAgentSessionLocationForTarget(target))
      ? target.worktree.path
      : null
  }
}
