/**
 * WSL hosts defaulting on also turned on the project-runtime Git router, which would silently move
 * an existing WSL-runtime project on a Windows drive (`C:\…`) from its pre-rollout split — worktree
 * commands in WSL, every other Git call on Windows — to WSL Git for everything. Once per profile,
 * at load, their drive repos are recorded so the router leaves them as they were.
 */
import { resolveProjectExecutionRuntime } from '../../../shared/execution-host/project-execution-runtime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { isWindowsDriveLocalGitRepo } from './wsl-drive-project-new-default'

type LegacyGitSettings = Pick<
  GlobalSettings,
  | 'localWindowsRuntimeDefault'
  | 'experimentalWslHosts'
  | 'experimentalWslHostsDefaultedOn'
  | 'wslDriveLegacyGitRepoIds'
>

/**
 * Sets `state.settings.wslDriveLegacyGitRepoIds` from the profile as saved on disk (before the
 * default-on rollout stamps its guard); true when the saved value changes. Reads no files.
 */
export function recordWslDriveLegacyGitProjects(
  state: {
    projects: Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>[]
    repos: Pick<Repo, 'id' | 'path' | 'kind' | 'executionHostId' | 'connectionId'>[]
    settings: Pick<LegacyGitSettings, 'localWindowsRuntimeDefault'> &
      Partial<Pick<LegacyGitSettings, 'wslDriveLegacyGitRepoIds'>>
  },
  savedSettings: Partial<LegacyGitSettings> | undefined,
  platform: string = process.platform
): boolean {
  const saved = savedSettings?.wslDriveLegacyGitRepoIds
  if (Array.isArray(saved)) {
    const ids = saved.filter((id): id is string => typeof id === 'string')
    state.settings.wslDriveLegacyGitRepoIds = ids
    return ids.length !== saved.length
  }
  // Turned on by hand before the rollout stamped its guard: the router already ran, so Git stays put.
  const routedBeforeRollout =
    savedSettings?.experimentalWslHostsDefaultedOn !== true &&
    savedSettings?.experimentalWslHosts === true
  state.settings.wslDriveLegacyGitRepoIds =
    platform !== 'win32' || routedBeforeRollout
      ? []
      : [...new Set(state.projects.flatMap((project) => repoIdsRouterWouldMove(project, state)))]
  return true
}

function repoIdsRouterWouldMove(
  project: Pick<Project, 'id' | 'sourceRepoIds' | 'localWindowsRuntimePreference'>,
  state: Parameters<typeof recordWslDriveLegacyGitProjects>[0]
): string[] {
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
    return []
  }
  // Judged per repo: one project can merge a `C:\` clone with an SSH or `\\wsl.localhost` one.
  return state.repos
    .filter((repo) => project.sourceRepoIds.includes(repo.id) && isWindowsDriveLocalGitRepo(repo))
    .map((repo) => repo.id)
}
