import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  getRepoIdFromWorktreeId,
  isFolderWorkspaceInstanceId,
  repoCatalogCoversWorktree
} from '../../../shared/worktree/id'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import {
  LOCAL_EXECUTION_HOST_ID,
  isRepoOnCatalogHost
} from '../../../shared/execution-host/execution-host'
import { resolveQualifiedFolderWorkspaceResult } from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalProjectRuntimeForRepo,
  type LaunchScopeRuntimeStore
} from '../../workspaces/execution-host/local-project-runtime-resolution'
import {
  getLocalProjectWorktreeGitOptionsForRuntime,
  getWorktreeMirrorDistroForRuntime
} from '../../workspaces/execution-host/project-runtime-git-options'

/** Where a workspace's naming agent runs. A runtime needing repair names nowhere until fixed. */
export type FirstWorkGenerationRuntime =
  | { kind: 'host' }
  | { kind: 'wsl'; distro: string }
  | { kind: 'repair-required'; error: string }

const HOST: FirstWorkGenerationRuntime = { kind: 'host' }

function fromDistro(distro: string | null | undefined): FirstWorkGenerationRuntime {
  return distro ? { kind: 'wsl', distro } : HOST
}

function repairRequired(
  runtime: ProjectExecutionRuntimeResolution | undefined
): FirstWorkGenerationRuntime | null {
  return runtime?.status === 'repair-required'
    ? {
        kind: 'repair-required',
        error: `The project's runtime needs repair before naming: ${runtime.repair.reason}`
      }
    : null
}

type GenerationStore = LaunchScopeRuntimeStore & Pick<RuntimeStore, 'getRepoForHost'>

export function localFolderProject(store: GenerationStore, id: string) {
  if (!isFolderWorkspaceInstanceId(id)) {
    return undefined
  }
  const repoId = getRepoIdFromWorktreeId(id)
  const repo = store.getRepoForHost
    ? store.getRepoForHost(repoId, LOCAL_EXECUTION_HOST_ID)
    : store.getRepo?.(repoId)
  return repo &&
    isFolderRepo(repo) &&
    isRepoOnCatalogHost(repo) &&
    repoCatalogCoversWorktree(repo, id)
    ? repo
    : undefined
}

/** Routes by the project runtime, as commit-message generation does, never by path alone. */
export function firstWorkGenerationRuntime(
  store: GenerationStore,
  worktreeId: string
): FirstWorkGenerationRuntime {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    return folderGenerationRuntime(store, worktreeId, scope.folderWorkspaceId)
  }
  // A repo on another host resolves no local runtime, so it names on this host as before.
  const repo =
    localFolderProject(store, worktreeId) ?? store.getRepo?.(getRepoIdFromWorktreeId(worktreeId))
  if (!repo) {
    return HOST
  }
  const runtime = resolveLocalProjectRuntimeForRepo(store, repo)
  return (
    repairRequired(runtime) ??
    fromDistro(getLocalProjectWorktreeGitOptionsForRuntime(repo, runtime).wslDistro)
  )
}

function folderGenerationRuntime(
  store: LaunchScopeRuntimeStore,
  worktreeId: string,
  folderWorkspaceId: string
): FirstWorkGenerationRuntime {
  // Non-throwing: an SSH or runtime-host folder has no local runtime and names as before.
  const selected = resolveQualifiedFolderWorkspaceResult(
    {
      folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
      projectGroups: store.getProjectGroups?.() ?? [],
      repos: store.getRepos?.() ?? []
    },
    folderWorkspaceId
  )
  if (selected.kind !== 'selected' || selected.value.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return HOST
  }
  const folder = selected.value.workspace
  const runtime = resolveLocalLaunchScopeRuntime(store, {
    id: worktreeId,
    path: folder.folderPath,
    connectionId: null,
    repo: null,
    folderWorkspace: { ...folder, executionHostId: LOCAL_EXECUTION_HOST_ID, connectionId: null }
  })
  if (!runtime) {
    // A folder with no project runtime is placed by its path, as its terminals are.
    return fromDistro(wslDistroForCommand(folder.folderPath))
  }
  return repairRequired(runtime) ?? fromDistro(getWorktreeMirrorDistroForRuntime(runtime))
}
