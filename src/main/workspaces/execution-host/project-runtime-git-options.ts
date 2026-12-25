import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import {
  resolveLocalProjectRuntimeForRepo,
  resolveLocalProjectRuntimesForRepos,
  type ProjectRuntimeResolutionStore
} from './local-project-runtime-resolution'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import { wslHostsOptedIn } from '../../wsl/host-lifecycle/wsl-host-gate'
import { isWslDriveLegacyGitRepo } from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import {
  assertWslBridgePathOnline,
  wslBridgeOffline
} from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'

export type LocalProjectGitExecOptions = {
  cwd: string
  wslDistro?: string
}

export type LocalProjectWorktreeGitOptions = {
  wslDistro?: string
}

export type LocalProjectGhExecOptions = LocalProjectWorktreeGitOptions & {
  ghAccount?: Repo['ghAccount']
}

export function getLocalProjectGitExecOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): LocalProjectGitExecOptions {
  // Keep Git aligned with agent/terminal runtimes; repair states must not silently select host Git.
  return getLocalProjectGitExecOptionsForRuntime(
    repo,
    resolveLocalProjectRuntimeForRepo(store, repo)
  )
}

function getLocalProjectGitExecOptionsForRuntime(
  repo: Repo,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): LocalProjectGitExecOptions {
  if (!projectRuntime) {
    return { cwd: repo.path }
  }
  if (projectRuntime.status === 'repair-required') {
    throw new Error(
      `Project runtime requires repair before git execution: ${projectRuntime.repair.reason}`
    )
  }
  if (projectRuntime.runtime.kind === 'wsl' && projectRuntime.runtime.git !== 'windows-host') {
    const { distro } = projectRuntime.runtime
    // Why: Git for a `\\wsl.localhost\<distro>` checkout always runs in that distro, whatever the
    // runtime says. Naming another distro (the global WSL default, say) adds it to the stopped-distro gates,
    // so a stopped default distro blocks this project's scans and Sleep can't find it. The path's
    // own distro keeps callers that read this as "runs in WSL" (chat scope, gh) on the right one.
    // Same distro in other case keeps the runtime's spelling: saved chat records compare it exactly.
    const pathDistro = parseWslUncPath(repo.path)?.distro
    const sameDistro = !pathDistro || pathDistro.toLowerCase() === distro.toLowerCase()
    return { cwd: repo.path, wslDistro: sameDistro ? distro : pathDistro }
  }
  return { cwd: repo.path }
}

export function getLocalProjectWorktreeGitOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): LocalProjectWorktreeGitOptions {
  const { wslDistro } = getLocalProjectGitExecOptions(store, repo)
  return wslDistro ? { wslDistro } : {}
}

/** Include the repo’s gh account binding; worktree Git options alone use the ambient login. */
export function getLocalProjectGhExecOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): LocalProjectGhExecOptions {
  // gh/glab often run with no cwd, only the distro: refuse by the project's own path, so a moved
  // project's runtime in the same distro keeps working.
  assertWslBridgePathOnline(repo.path)
  return {
    ...getLocalProjectWorktreeGitOptions(store, repo),
    ...(repo.ghAccount ? { ghAccount: repo.ghAccount } : {})
  }
}

/** Speculative prefetch falls back to host Git for unresolved runtimes instead of raising a repair error. */
export function getWorktreeCreatePrefetchGitOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): LocalProjectWorktreeGitOptions {
  if (isFolderRepo(repo)) {
    return {}
  }
  const projectRuntime = resolveLocalProjectRuntimeForRepo(store, repo)
  if (!projectRuntime || projectRuntime.status !== 'resolved') {
    return {}
  }
  return getLocalProjectWorktreeGitOptionsForRuntime(repo, projectRuntime)
}

/** Base-ref and remote-identity reads follow the runtime only once the user opted in to WSL hosts. */
export function getProjectRuntimeReadGitOptions(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): LocalProjectWorktreeGitOptions {
  const settings = store.getSettings?.()
  if (!wslHostsOptedIn(settings)) {
    return {}
  }
  // Pre-rollout repos keep reading on the host, as they did before WSL hosts.
  return isWslDriveLegacyGitRepo(settings, repo.id)
    ? {}
    : getWorktreeCreatePrefetchGitOptions(store, repo)
}

/**
 * `getProjectRuntimeReadGitOptions` for many repos in O(projects + repos): only local repo rows whose
 * reads run in a distro are keyed. Null, with no work, off Windows or when no project runs in WSL.
 */
export function indexProjectRuntimeReadGitOptions(
  store: ProjectRuntimeResolutionStore,
  repos: readonly Repo[]
): ReadonlyMap<Repo, LocalProjectWorktreeGitOptions> | null {
  if (process.platform !== 'win32') {
    return null
  }
  const settings = store.getSettings?.()
  if (!wslHostsOptedIn(settings)) {
    return null
  }
  const anyWslRuntime =
    settings?.localWindowsRuntimeDefault?.kind === 'wsl' ||
    (store.getProjects?.() ?? []).some(
      (project) => project.localWindowsRuntimePreference?.kind === 'wsl'
    )
  if (!anyWslRuntime) {
    return null
  }
  const legacyRepoIds = new Set(settings?.wslDriveLegacyGitRepoIds ?? [])
  const runtimes = resolveLocalProjectRuntimesForRepos(store, repos)
  // Keyed by row: a same-id twin on another host is its own row, never the local one's.
  const index = new Map<Repo, LocalProjectWorktreeGitOptions>()
  for (const repo of repos) {
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const runtime = runtimes.get(repo.id)
    if (isFolderRepo(repo) || legacyRepoIds.has(repo.id) || runtime?.status !== 'resolved') {
      continue
    }
    const options = getLocalProjectWorktreeGitOptionsForRuntime(repo, runtime)
    if (options.wslDistro) {
      index.set(repo, options)
    }
  }
  return index
}

export function getLocalProjectWorktreeGitOptionsForRuntime(
  repo: Repo,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): LocalProjectWorktreeGitOptions {
  // Reuse batch-resolved runtimes to avoid rescanning projects per repo during polls.
  const { wslDistro } = getLocalProjectGitExecOptionsForRuntime(repo, projectRuntime)
  return wslDistro ? { wslDistro } : {}
}

/** Unresolved runtimes retain Windows-side worktree placement instead of blocking creation. */
export function getWorktreeMirrorDistro(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): string | undefined {
  return getWorktreeMirrorDistroForRuntime(resolveLocalProjectRuntimeForRepo(store, repo))
}

/**
 * Where a new worktree goes. While the bridge is offline a local project's folder inside a distro
 * is offline the moment it is saved, so new ones use the Windows workspace folder. Existing
 * mirrored worktrees keep their roots: authorization and identity still read the mirror distro.
 */
export function getWorktreeCreationMirrorDistro(
  store: ProjectRuntimeResolutionStore,
  repo: Repo
): string | undefined {
  const distro = getWorktreeMirrorDistro(store, repo)
  return distro && wslBridgeOffline() && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    ? undefined
    : distro
}

export function getWorktreeMirrorDistroForRuntime(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): string | undefined {
  if (!projectRuntime || projectRuntime.status !== 'resolved') {
    return undefined
  }
  // Windows Git can't use a worktree WSL Git would create inside the distro.
  return projectRuntime.runtime.kind === 'wsl' && projectRuntime.runtime.git !== 'windows-host'
    ? projectRuntime.runtime.distro
    : undefined
}
