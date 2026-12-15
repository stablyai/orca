import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings,
  workspaceRootMirrorsIntoWsl
} from '../ipc/worktrees/paths/worktree-logic'
import { getWorktreeMirrorDistroForRuntime } from '../workspaces/execution-host/project-runtime-git-options'
import {
  resolveLocalProjectRuntimesForRepos,
  type ProjectRuntimeResolutionStore
} from '../workspaces/execution-host/local-project-runtime-resolution'
import { wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'

export type PerfNoticeSignalStore = Omit<ProjectRuntimeResolutionStore, 'getSettings'> & {
  getSettings: () => Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces'> &
    ReturnType<NonNullable<ProjectRuntimeResolutionStore['getSettings']>>
  getRepos: () => Repo[]
  getAllWorktreeMetaForHost: (
    executionHostId: typeof LOCAL_EXECUTION_HOST_ID
  ) => Record<string, { archivedCheckout?: unknown }>
}

/** The folders whose disks hold local workspaces: where each project creates new ones (resolved as
 *  creation does), then each existing workspace itself, since one can be its own mounted volume.
 *  WSL roots are skipped: resolving or reading them can wake a distro. */
export function localWorktreeRoots(store: PerfNoticeSignalStore): Map<string, string> {
  // Why: only rows whose files provably live here, matching what local cleanup owns.
  const repos = store.getRepos().filter((repo) => isRepoOnCatalogHost(repo) && !isFolderRepo(repo))
  if (repos.length === 0) {
    return new Map()
  }
  const settings = store.getSettings()
  // Why: one pass over projects for every repo, not one per repo.
  const runtimes =
    process.platform === 'win32' ? resolveLocalProjectRuntimesForRepos(store, repos) : null
  const roots = new Map<string, string>()
  const add = (path: string): void => {
    const key = normalizeRuntimePathForComparison(path)
    if (!roots.has(key) && !wslDistroForPath(path)) {
      roots.set(key, path)
    }
  }
  const checkoutByRepoId = new Map<string, string>()
  for (const repo of repos) {
    const mirrorDistro = runtimes
      ? getWorktreeMirrorDistroForRuntime(runtimes.get(repo.id))
      : undefined
    // Why: workspaces made before a switch to WSL stay on the Windows disk.
    checkoutByRepoId.set(repo.id, normalizeRuntimePathForComparison(repo.path))
    const pathSettings = getWorktreePathSettings(repo, settings, mirrorDistro)
    if (!workspaceRootMirrorsIntoWsl(repo.path, pathSettings)) {
      add(computeWorkspaceRoot(repo.path, pathSettings))
    }
  }
  // Why: this machine's rows only; remote hosts can reuse a repo id for their own paths.
  const metaById = store.getAllWorktreeMetaForHost(LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, meta] of Object.entries(metaById)) {
    const parsed = splitWorktreeId(worktreeId)
    const checkout = parsed ? checkoutByRepoId.get(parsed.repoId) : undefined
    if (
      parsed &&
      checkout !== undefined &&
      !meta.archivedCheckout &&
      normalizeRuntimePathForComparison(parsed.worktreePath) !== checkout
    ) {
      add(parsed.worktreePath)
    }
  }
  return roots
}
