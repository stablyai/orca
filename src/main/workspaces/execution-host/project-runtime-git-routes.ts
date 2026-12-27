/** The route table behind project-runtime-git-router.ts: each local repo and worktree folder's Git. */
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { isWslDriveLegacyGitRepo } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'

export type ProjectRuntimeGitRouterStore = {
  getRepos: () => Repo[]
  getProjects: () => Project[]
  getSettings: () => Partial<
    Pick<
      GlobalSettings,
      'localWindowsRuntimeDefault' | 'experimentalWslHosts' | 'wslDriveLegacyGitRepoIds'
    >
  >
  getAllWorktreeMeta: () => Record<string, unknown>
}

/** `legacy`: a pre-rollout repo left on its split, so host Git here is by design. */
export type Route = { root: string; wslDistro: string | undefined; legacy?: boolean }

export function buildProjectRuntimeGitRoutes(store: ProjectRuntimeGitRouterStore): Route[] {
  const ownerByRepoId = new Map<string, Project>()
  for (const project of store.getProjects()) {
    for (const repoId of project.sourceRepoIds) {
      // First owner wins.
      if (!ownerByRepoId.has(repoId)) {
        ownerByRepoId.set(repoId, project)
      }
    }
  }
  const settings = store.getSettings()
  const globalDefault = settings.localWindowsRuntimeDefault
  const localRepos = new Map(
    store
      .getRepos()
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map((repo) => [repo.id, repo])
  )
  const routeByRepo = new Map<string, Omit<Route, 'root'>>()
  // Host-Git routes stay too, so a project nested in a WSL one keeps its own Git.
  const routes: Route[] = []
  for (const repo of localRepos.values()) {
    // Pre-rollout repos keep their split: worktree commands name their distro themselves.
    const legacy = isWslDriveLegacyGitRepo(settings, repo.id)
    const repoRoute = legacy
      ? { wslDistro: undefined, legacy }
      : { wslDistro: wslGitDistro(repo, ownerByRepoId, globalDefault) }
    routeByRepo.set(repo.id, repoRoute)
    routes.push({ root: normalizeRuntimePathForComparison(repo.path), ...repoRoute })
  }
  const allMeta = store.getAllWorktreeMeta()
  for (const worktreeId in allMeta) {
    if (!Object.hasOwn(allMeta, worktreeId)) {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const parsed = localRepos.has(repoId) ? splitWorktreeIdForFilesystem(worktreeId) : null
    if (parsed) {
      routes.push({
        root: normalizeRuntimePathForComparison(parsed.worktreePath),
        wslDistro: undefined,
        ...routeByRepo.get(repoId)
      })
    }
  }
  // Longest first, so a worktree nested in another project's folder takes its own runtime.
  return routes.sort((left, right) => right.root.length - left.root.length)
}

/**
 * From the saved preference alone, not WSL's discovery caches: a missing distro makes the call
 * fail in WSL, which is safe, where falling back to host Git on a WSL checkout is not.
 */
function wslGitDistro(
  repo: Repo,
  ownerByRepoId: ReadonlyMap<string, Project>,
  globalWindowsRuntimeDefault: unknown
): string | undefined {
  if (isFolderRepo(repo)) {
    return undefined
  }
  const project = ownerByRepoId.get(repo.id)
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project?.id ?? repo.id,
    projectRuntimePreference: project?.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault
  })
  return resolution.status === 'resolved' &&
    resolution.runtime.kind === 'wsl' &&
    resolution.runtime.git !== 'windows-host'
    ? resolution.runtime.distro
    : undefined
}
