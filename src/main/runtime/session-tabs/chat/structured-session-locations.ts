import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { resolveWorktreeHostRouting } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import type { GitWorktreeSelectorOptions } from '../../workspaces/catalog/workspace-selector-candidates'
import type { Repo } from '#shared/repository/repo-types'
import { rowlessWslMovedProjectForWorkspace } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'

function workspaceIdOfSelector(selector: string): string {
  return selector.startsWith('id:') ? selector.slice('id:'.length) : selector
}

export type StructuredSessionLocationsHost = {
  getStore(): RuntimeStore | null
  requireStore(): RuntimeStore
  resolveFileTarget: RuntimeWorkspaceFileTargets['resolveFileTarget']
}

/** Where a workspace's structured chats run: its execution host, WSL distro, id and kind. */
export class StructuredSessionLocations {
  constructor(private readonly host: StructuredSessionLocationsHost) {}

  async resolve(
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): Promise<AgentSessionExecutionLocation> {
    let target: Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>>
    try {
      target = await this.host.resolveFileTarget(worktreeSelector, options)
    } catch (error) {
      // Only what no row resolves: a host twin's same-id workspace keeps resolving to its host.
      const moved = this.rowlessMoved(worktreeSelector)
      if (moved) {
        return moved
      }
      throw error
    }
    return this.ofTarget(target)
  }

  /** Whether a selector names a moved project's workspace whose retained row is gone. */
  isRowlessWslMovedWorkspace(selector: string): boolean {
    return (
      rowlessWslMovedProjectForWorkspace(this.host.getStore(), workspaceIdOfSelector(selector)) !==
      null
    )
  }

  /** A moved chat's location once its retained row is gone, derived as that row derived it. */
  private rowlessMoved(selector: string): AgentSessionExecutionLocation | null {
    const workspaceId = workspaceIdOfSelector(selector)
    const project = rowlessWslMovedProjectForWorkspace(this.host.getStore(), workspaceId)
    // A folder key carries no path, so any row of that id (the host's twin) owns the selector.
    const twin =
      project?.kind === 'folder' &&
      (this.host.getStore()?.getFolderWorkspaces?.() ?? []).some((row) => row.id === project.id)
    if (!project || twin) {
      return null
    }
    const { id, displayName, path } = project
    const worktreePath = splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
    return this.locate(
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

  ofTarget(
    target: Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>>
  ): AgentSessionExecutionLocation {
    const routing = resolveWorktreeHostRouting(
      this.host.getStore()?.getRepos() ?? [],
      target.worktree
    )
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const folderScope = parseWorkspaceKey(target.worktree.id)
    // The floating workspace is a plain directory with no repo git options, which is exactly what
    // `folder` denotes here — it describes how Orca manages the place, not whether git is in it.
    const folderWorkspace =
      folderScope?.type === 'folder' || isFloatingWorkspaceId(target.worktree.id)
    return this.locate({
      repo: routing.kind === 'resolved' ? routing.repo : null,
      executionHostId: target.executionHostId,
      workspaceId: target.worktree.id,
      workspacePath: target.worktree.path,
      folderWorkspace
    })
  }

  ofRepo(
    repo: Repo,
    workspace?: {
      id: string
      path: string
      hostId?: AgentSessionExecutionLocation['executionHostId']
    } | null
  ): AgentSessionExecutionLocation {
    return this.locate({
      repo,
      executionHostId: workspace?.hostId ?? getRepoExecutionHostId(repo),
      workspaceId: workspace?.id ?? '',
      workspacePath: workspace?.path ?? repo.path,
      folderWorkspace: workspace ? parseWorkspaceKey(workspace.id)?.type === 'folder' : false
    })
  }

  private locate(place: {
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
        ? (getLocalProjectWorktreeGitOptions(this.host.requireStore(), repo).wslDistro ?? null)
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
}
