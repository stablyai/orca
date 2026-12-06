/**
 * WSL hosts defaulting on also turned on the project-runtime Git router, which silently moved an
 * existing WSL-runtime project on a Windows drive (`C:\…`) from Git for Windows to WSL Git over
 * `/mnt`. Once per profile, such a project gets the same Windows-Git pin a new one gets, so its Git
 * stays where it ran; the project's Git row still switches it back to WSL Git.
 */
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'
import { readMainCheckoutWorktreeLinks } from './wsl-drive-project-new-default'

type UpgradePinSettings = Pick<
  GlobalSettings,
  | 'localWindowsRuntimeDefault'
  | 'experimentalWslHosts'
  | 'experimentalWslHostsDefaultedOn'
  | 'wslDriveProjectsPinnedToWindowsGit'
>

export type WslDriveProjectUpgradePinEnv = {
  platform: string
  /** `gitdir` links of the repo's linked worktrees; null when they can't be read. */
  readWorktreeLinks: (repoPath: string) => string[] | null
}

/**
 * Pins eligible projects and stamps the one-shot guard; true when it wrote anything.
 * `savedSettings` is the profile as read from disk, before the default-on rollout normalized it.
 */
export function pinExistingWslDriveProjectsToWindowsGit<
  P extends Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>
>(
  state: {
    projects: P[]
    repos: Pick<Repo, 'id' | 'path' | 'kind' | 'executionHostId' | 'connectionId'>[]
    settings: Pick<UpgradePinSettings, 'localWindowsRuntimeDefault'> &
      Partial<Pick<UpgradePinSettings, 'wslDriveProjectsPinnedToWindowsGit'>>
  },
  savedSettings: Partial<UpgradePinSettings> | undefined,
  env: WslDriveProjectUpgradePinEnv = {
    platform: process.platform,
    readWorktreeLinks: readMainCheckoutWorktreeLinks
  }
): boolean {
  if (savedSettings?.wslDriveProjectsPinnedToWindowsGit === true) {
    return false
  }
  state.settings.wslDriveProjectsPinnedToWindowsGit = true
  // Turned on by hand before the rollout stamped its guard: the router already ran, so Git stays put.
  const routedBeforeRollout =
    savedSettings?.experimentalWslHostsDefaultedOn !== true &&
    savedSettings?.experimentalWslHosts === true
  if (env.platform !== 'win32' || routedBeforeRollout) {
    return true
  }
  // New rows, since a loaded row can still be the parsed object other readers hold.
  state.projects = state.projects.map((project) => {
    const distro = upgradePinDistro(project, state, env)
    return distro
      ? { ...project, localWindowsRuntimePreference: { kind: 'wsl', distro, git: 'windows-host' } }
      : project
  })
  return true
}

/** The distro to pin `project` to, or null when its Git never moved or Windows Git can't own it. */
function upgradePinDistro(
  project: Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>,
  state: Pick<Parameters<typeof pinExistingWslDriveProjectsToWindowsGit>[0], 'repos' | 'settings'>,
  env: WslDriveProjectUpgradePinEnv
): string | null {
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: state.settings.localWindowsRuntimeDefault
  })
  if (
    resolution.status !== 'resolved' ||
    resolution.runtime.kind !== 'wsl' ||
    resolution.runtime.git === 'windows-host'
  ) {
    return null
  }
  // Folder repos run no Git, so only Git repos decide.
  const repos = state.repos.filter(
    (repo) => project.sourceRepoIds.includes(repo.id) && !isFolderRepo(repo)
  )
  if (repos.length === 0) {
    return null
  }
  for (const repo of repos) {
    // The router only ever moved local drive-path Git; UNC and host repos already ran where they do.
    if (
      getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
      !/^[A-Za-z]:[\\/]/.test(repo.path)
    ) {
      return null
    }
    // Same refusal as conversion: worktrees WSL Git wrote carry links Windows Git can't follow.
    const links = env.readWorktreeLinks(repo.path)
    if (!links || links.some((link) => isForeignLink(link, false))) {
      return null
    }
  }
  return resolution.runtime.distro
}
