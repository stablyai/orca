/**
 * WSL hosts defaulting on also turned on the project-runtime Git router, which silently moved an
 * existing WSL-runtime project on a Windows drive (`C:\…`) from Git for Windows to WSL Git over
 * `/mnt`. Once per profile, such a project gets the same Windows-Git pin a new one gets, so its Git
 * stays where it ran; the project's Git row still switches it back to WSL Git.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { LocalWindowsRuntimePreference } from '../../../shared/execution-host/project-runtime-preference'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project, ProjectUpdateArgs } from '../../../shared/project/project-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'

type UpgradePinSettings = Pick<
  GlobalSettings,
  | 'localWindowsRuntimeDefault'
  | 'experimentalWslHosts'
  | 'experimentalWslHostsDefaultedOn'
  | 'wslDriveProjectsPinnedToWindowsGit'
>

/**
 * At load, from the profile as read from disk (before the default-on rollout stamps its guard):
 * stamps the guard when no project can need the pin; true when it wrote. Otherwise the guard stays
 * unset for the startup pass below.
 */
export function settleWslDriveProjectUpgradePinOnLoad(
  settings: Partial<Pick<UpgradePinSettings, 'wslDriveProjectsPinnedToWindowsGit'>>,
  savedSettings: Partial<UpgradePinSettings> | undefined,
  platform: string = process.platform
): boolean {
  if (savedSettings?.wslDriveProjectsPinnedToWindowsGit === true) {
    return false
  }
  // Turned on by hand before the rollout stamped its guard: the router already ran, so Git stays put.
  const routedBeforeRollout =
    savedSettings?.experimentalWslHostsDefaultedOn !== true &&
    savedSettings?.experimentalWslHosts === true
  if (platform !== 'win32' || routedBeforeRollout) {
    settings.wslDriveProjectsPinnedToWindowsGit = true
    return true
  }
  return false
}

export type WslDriveProjectUpgradePinStore = {
  getProjects: () => Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>[]
  getRepos: () => Pick<Repo, 'id' | 'path' | 'kind' | 'executionHostId' | 'connectionId'>[]
  getSettings: () => Pick<UpgradePinSettings, 'localWindowsRuntimeDefault'> &
    Partial<Pick<UpgradePinSettings, 'wslDriveProjectsPinnedToWindowsGit'>>
  updateProject: (id: string, updates: ProjectUpdateArgs['updates']) => unknown
  updateSettings: (updates: Partial<GlobalSettings>) => unknown
}

export type WslDriveProjectUpgradePinEnv = {
  platform: string
  /** `gitdir` links of the repo's linked worktrees; null when they can't be read. */
  readWorktreeLinks: (repoPath: string) => Promise<string[] | null>
  /** Startup waits no longer than this for the links; a read still pending counts as unreadable. */
  budgetMs: number
}

/**
 * Startup, before the Git router installs: pins every eligible project, then stamps the guard.
 * Asynchronous so a slow or dead mapped drive can't stall the main thread.
 */
export async function pinExistingWslDriveProjectsToWindowsGit(
  store: WslDriveProjectUpgradePinStore,
  env: WslDriveProjectUpgradePinEnv = {
    platform: process.platform,
    readWorktreeLinks: readMainCheckoutWorktreeLinksAsync,
    budgetMs: 2000
  }
): Promise<void> {
  if (env.platform !== 'win32' || store.getSettings().wslDriveProjectsPinnedToWindowsGit) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), env.budgetMs)
  })
  const readLinks = (repoPath: string): Promise<string[] | null> =>
    Promise.race([env.readWorktreeLinks(repoPath).catch(() => null), deadline])
  try {
    const pins = await Promise.all(
      store.getProjects().map(async (project) => ({
        id: project.id,
        preference: await upgradePin(project, store, readLinks)
      }))
    )
    for (const { id, preference } of pins) {
      if (preference) {
        store.updateProject(id, { localWindowsRuntimePreference: preference })
      }
    }
    store.updateSettings({ wslDriveProjectsPinnedToWindowsGit: true })
  } finally {
    clearTimeout(timer)
  }
}

/** The pin for `project`, or null when its Git never moved or WSL Git owns its worktrees. */
async function upgradePin(
  project: ReturnType<WslDriveProjectUpgradePinStore['getProjects']>[number],
  store: WslDriveProjectUpgradePinStore,
  readLinks: (repoPath: string) => Promise<string[] | null>
): Promise<LocalWindowsRuntimePreference | null> {
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project.id,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: store.getSettings().localWindowsRuntimeDefault
  })
  if (
    resolution.status !== 'resolved' ||
    resolution.runtime.kind !== 'wsl' ||
    resolution.runtime.git === 'windows-host'
  ) {
    return null
  }
  // Folder repos run no Git, so only Git repos decide.
  const repos = store
    .getRepos()
    .filter((repo) => project.sourceRepoIds.includes(repo.id) && !isFolderRepo(repo))
  // The router only ever moved local drive-path Git; UNC and host repos already ran where they do.
  if (
    repos.length === 0 ||
    repos.some(
      (repo) =>
        getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
        !/^[A-Za-z]:[\\/]/.test(repo.path)
    )
  ) {
    return null
  }
  // Only links WSL Git wrote keep it on WSL; unreadable links pin, as stable ran Windows Git there.
  const links = await Promise.all(repos.map((repo) => readLinks(repo.path)))
  if (links.some((repoLinks) => repoLinks?.some((link) => isForeignLink(link, false)))) {
    return null
  }
  return { kind: 'wsl', distro: resolution.runtime.distro, git: 'windows-host' }
}

/** Only a main checkout's `.git` folder; a linked worktree or submodule reads as unknown. */
async function readMainCheckoutWorktreeLinksAsync(repoPath: string): Promise<string[] | null> {
  const gitDir = join(repoPath, '.git')
  if (!(await stat(gitDir)).isDirectory()) {
    return null
  }
  const root = join(gitDir, 'worktrees')
  const names: string[] = await readdir(root).catch(() => [])
  const links = await Promise.all(
    names.map((name) =>
      readFile(join(root, name, 'gitdir'), 'utf8').then(
        (link) => link.trim(),
        () => null
      )
    )
  )
  return links.filter((link): link is string => link !== null)
}
