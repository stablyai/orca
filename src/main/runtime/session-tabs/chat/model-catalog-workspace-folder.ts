import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { StructuredSessionLocations } from './structured-session-locations'
import {
  isNativeLocalLocation,
  getConnectionExecutionHostId,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import {
  composeWorktreeId,
  isFolderWorkspaceInstanceId,
  splitWorktreeIdForFilesystem
} from '#shared/worktree/id'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import type { Repo } from '#shared/repository/repo-types'

type FileTarget = Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>>

export type ModelCatalogWorkspaceFolderHost = {
  resolveFileTarget: RuntimeWorkspaceFileTargets['resolveFileTarget']
  targetOf(worktree: ResolvedWorktree): FileTarget
  resolveFolder(selector: string): FolderWorkspace | null
  folderToWorktree(folder: FolderWorkspace): ResolvedWorktree
  folderConnectionId(folder: FolderWorkspace): string | null
  explicitWorktreeId(selector: string): string | null
  selectRepos(selector: string): Promise<Repo[]>
  resolveScopedId(worktreeId: string): Promise<ResolvedWorktree | null>
  buildWorktree(worktreeId: string): ResolvedWorktree | null
}

/** The folder a model catalog read may inspect, found without listing worktrees. */
export class ModelCatalogWorkspaceFolder {
  constructor(
    private readonly host: ModelCatalogWorkspaceFolderHost,
    private readonly locations: StructuredSessionLocations
  ) {}

  /** The folder a model catalog read may inspect for project settings; null when the selected
   *  workspace is not a native local directory or names no single workspace. */
  async resolve(selector: string): Promise<string | null> {
    try {
      const target = isFloatingWorkspaceSelector(selector)
        ? await this.host.resolveFileTarget(selector)
        : await this.targetNamed(selector)
      return target && isNativeLocalLocation(this.locations.ofTarget(target))
        ? target.worktree.path
        : null
    } catch {
      return null
    }
  }

  /** The one workspace a catalog read names, derived from its selector and the repo rows without
   *  listing all worktrees: a model picker's cost must not grow with the fleet. */
  private async targetNamed(selector: string): Promise<FileTarget | null> {
    const folder = this.host.resolveFolder(selector)
    if (folder) {
      return {
        worktree: this.host.folderToWorktree(folder),
        executionHostId: getConnectionExecutionHostId(this.host.folderConnectionId(folder))
      }
    }
    let worktreeId = this.host.explicitWorktreeId(selector)
    const byPath = selector.startsWith('path:')
    if (byPath) {
      const repos = await this.host.selectRepos(selector)
      // The same path on two hosts names no one workspace.
      if (new Set(repos.map(getRepoExecutionHostId)).size !== 1) {
        return null
      }
      worktreeId = composeWorktreeId(repos[0].id, repos[0].path)
    } else if (!worktreeId && splitWorktreeIdForFilesystem(selector)) {
      worktreeId = selector
    }
    // An instance ID encodes the project folder, but its registered task can live elsewhere.
    if (worktreeId && !byPath && isFolderWorkspaceInstanceId(worktreeId)) {
      const instance = await this.host.resolveScopedId(worktreeId)
      return instance && !parseWslUncPath(instance.path) ? this.host.targetOf(instance) : null
    }
    const worktree = worktreeId ? this.host.buildWorktree(worktreeId) : null
    return worktree ? this.host.targetOf(worktree) : null
  }
}
