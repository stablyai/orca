// Cloud environments moved into projects: where Orca Cloud serves Cloud projects, each project's
// Settings › Orca Cloud is the one editor for its setup (install script, size, builds), so the
// standalone Settings › Orca Cloud › Cloud environments page leaves the nav and its links land there.
// Where Cloud projects aren't served (the control plane answers 404), the page stays as it was.
import { orcaCloudProjectIdOf } from '../../../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { isGitRepoKind } from '../../../../../shared/repository/repo-kind'
import type { SettingsNavSection, SettingsNavTarget } from '../navigation/settings-navigation-types'

/** Project settings › Orca Cloud (the subpage's root and its deep-link section id). */
export const PROJECT_ORCA_CLOUD_ANCHOR = 'project-orca-cloud'

const ENVIRONMENTS_PANE = 'cloud-environments'

/** Drops the standalone page from the nav once projects carry their own Cloud setup. */
export function hideMovedCloudEnvironments(
  sections: SettingsNavSection[],
  cloudProjectsAvailable: boolean | null
): SettingsNavSection[] {
  return cloudProjectsAvailable === true
    ? sections.filter((section) => section.id !== ENVIRONMENTS_PANE)
    : sections
}

type RepoPickState = {
  repos: readonly Pick<Repo, 'id' | 'kind'>[]
  projects: readonly Pick<Project, 'cloudTarget' | 'sourceRepoIds'>[] | null | undefined
  activeRepoId: string | null
}

/**
 * The project an old environments link means: the one asked for, else the active repo's when it runs
 * on Orca Cloud, else the first project that does, else the active repo (its page offers to turn
 * Orca Cloud on), else the first repository. Folders never run on Orca Cloud.
 */
export function pickOrcaCloudProjectRepoId(
  state: RepoPickState,
  requested: string | null | undefined
): string | null {
  const gitRepos = new Set(state.repos.filter((repo) => isGitRepoKind(repo)).map((repo) => repo.id))
  if (requested && gitRepos.has(requested)) {
    return requested
  }
  const linked = (state.projects ?? []).filter((project) => orcaCloudProjectIdOf(project) !== null)
  const active = state.activeRepoId && gitRepos.has(state.activeRepoId) ? state.activeRepoId : null
  if (active && linked.some((project) => project.sourceRepoIds.includes(active))) {
    return active
  }
  for (const project of linked) {
    const repoId = project.sourceRepoIds.find((id) => gitRepos.has(id))
    if (repoId) {
      return repoId
    }
  }
  return active ?? gitRepos.values().next().value ?? null
}

/**
 * Old links to the standalone page (pane `cloud-environments`, its `repoId` naming the workspace's
 * repository when the caller knew it) open that project's Settings › Orca Cloud. Unchanged while Cloud
 * projects aren't served, or with no repository to open.
 */
export function resolveCloudEnvironmentsTarget<
  T extends { pane: SettingsNavTarget; repoId?: string | null; sectionId?: string }
>(target: T, cloudProjectsAvailable: boolean | null, state: RepoPickState): T {
  if (target.pane !== ENVIRONMENTS_PANE || cloudProjectsAvailable !== true) {
    return target
  }
  const repoId = pickOrcaCloudProjectRepoId(state, target.repoId)
  return repoId ? { ...target, pane: 'repo', repoId, sectionId: PROJECT_ORCA_CLOUD_ANCHOR } : target
}
