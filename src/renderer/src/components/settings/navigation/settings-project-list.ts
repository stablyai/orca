import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { projectHostSetupProjectionFromRepos } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import { getRepoHostIdentityForParts } from '../../../../../shared/repository/repo-host-identity'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { ProjectGroupingModel } from '../../../../../shared/sidebar-list/sections/project-section-grouping'
import type { ProjectGroupingClientSettings } from '../../../../../shared/project/grouping/project-grouping-settings'
import {
  getCheckoutGroupDisplayName,
  isCheckoutGroupProjectId
} from '../../../../../shared/project/grouping/checkout-group-display-names'

export type SettingsProjectGrouping = ProjectGroupingModel &
  Pick<ProjectGroupingClientSettings, 'checkoutGroupDisplayNames'>

export type SettingsCheckoutGroup = {
  projectId: string
  defaultName: string
  displayName: string
  searchKeywords: string[]
}

export type SettingsProject = {
  project: Project
  setups: ProjectHostSetup[]
  representativeRepoId: string
  selectionKey: string
  checkoutGroup?: SettingsCheckoutGroup
}

function getCheckoutSelectionKey(projectId: string, repoId: string): string {
  return `${projectId}::setup:${repoId}`
}

/** Carry the latest explicit host pick across split/unsplit selection keys while that host remains present. */
export function getSettingsEntryHostSelection(
  settingsProject: SettingsProject,
  hostSelection: Readonly<Record<string, ExecutionHostId>>,
  setupSelection: Readonly<Record<string, string>>
): { hostId: ExecutionHostId | undefined; setupId: string | undefined } {
  const { selectionKey, setups } = settingsProject
  const keys = new Set([
    selectionKey,
    ...setups.map((setup) => getCheckoutSelectionKey(selectionKey, setup.repoId))
  ])
  // Selection records are ordered by the store's last explicit pick, including alias keys.
  for (const key of Object.keys(hostSelection).toReversed()) {
    if (!keys.has(key)) {
      continue
    }
    const hostId = hostSelection[key]
    const setupId = setupSelection[key]
    const setup = setups.find(
      (candidate) =>
        candidate.hostId === hostId &&
        (!setupId || candidate.id === setupId || candidate.repoId === setupId)
    )
    if (setup) {
      return { hostId, setupId: setup.id }
    }
  }
  return { hostId: undefined, setupId: undefined }
}

export type SettingsProjectRemovalScope = 'project' | 'checkout'

/** Prefer local, then lowest repo ID, to keep navigation and pane identity stable until that repo is removed. */
export function getSettingsProjectRepresentativeRepoId(
  setups: readonly ProjectHostSetup[]
): string {
  const localSetup = setups.find(
    (setup) => setup.hostId === LOCAL_EXECUTION_HOST_ID && setup.repoId.trim().length > 0
  )
  if (localSetup) {
    return localSetup.repoId
  }
  let lowest = ''
  for (const setup of setups) {
    const repoId = setup.repoId.trim()
    if (repoId.length > 0 && (lowest === '' || repoId < lowest)) {
      lowest = repoId
    }
  }
  return lowest
}

export function buildSettingsProjectList(
  repos: readonly Repo[],
  projectGrouping?: SettingsProjectGrouping
): SettingsProject[] {
  const projection = projectHostSetupProjectionFromRepos(
    // Folders keep their own identity even if a former Git registration left metadata behind.
    repos.map((repo) =>
      isFolderRepo(repo)
        ? { ...repo, upstream: undefined, gitRemoteIdentity: undefined, repoIcon: undefined }
        : repo
    )
  )
  const projectById = new Map(projection.projects.map((project) => [project.id, project]))
  const suppliedSetupByCheckout = new Map(
    projectGrouping?.projectHostSetups.map((setup) => [getSettingsSetupCheckoutKey(setup), setup])
  )
  // Index once per refresh to avoid quadratic scans across projects.
  const entriesByKey = new Map<string, Omit<SettingsProject, 'representativeRepoId'>>()
  for (const derivedSetup of projection.setups) {
    const setup =
      suppliedSetupByCheckout.get(getSettingsSetupCheckoutKey(derivedSetup)) ?? derivedSetup
    const project = projectById.get(derivedSetup.projectId)
    if (!project) {
      continue
    }
    const key = project.id
    const entry = entriesByKey.get(key)
    if (entry) {
      entry.setups.push(setup)
    } else {
      entriesByKey.set(key, {
        selectionKey: key,
        project,
        setups: [setup]
      })
    }
  }
  const namedProjects = new Set(
    projectGrouping?.projects
      .filter((project) => project.isStandalone || project.members?.length)
      .map((project) => project.id)
  )
  return [...entriesByKey.values()].map((entry) => {
    const { project, setups } = entry
    if (
      setups.length > 1 &&
      !setups.some((setup) => namedProjects.has(setup.projectId)) &&
      isCheckoutGroupProjectId(project.id)
    ) {
      const defaultName = project.id.startsWith('github:')
        ? project.id.slice('github:'.length).split('/').slice(-2).join('/')
        : project.id.slice(project.id.indexOf('/') + 1)
      entry.checkoutGroup = {
        projectId: project.id,
        defaultName,
        searchKeywords: [
          defaultName,
          ...setups.flatMap((setup) => [setup.displayName, setup.path])
        ],
        displayName:
          getCheckoutGroupDisplayName(projectGrouping?.checkoutGroupDisplayNames, project.id) ??
          defaultName
      }
    }
    return { ...entry, representativeRepoId: getSettingsProjectRepresentativeRepoId(setups) }
  })
}

export function getSettingsSetupCheckoutKey(setup: ProjectHostSetup): string {
  return `${getRepoHostIdentityForParts(setup.repoId, setup.hostId)}\0${normalizeRuntimePathForComparison(setup.path.trim())}`
}

/** Validate saved host selection against live setups; fall back to Settings host, local, ready, then first. */
export function resolveEffectiveProjectHost(
  setups: readonly ProjectHostSetup[],
  selectedHostId: ExecutionHostId | undefined,
  fallbackHostId?: ExecutionHostId
): ExecutionHostId | undefined {
  if (setups.length === 0) {
    return undefined
  }
  if (selectedHostId && setups.some((setup) => setup.hostId === selectedHostId)) {
    return selectedHostId
  }
  if (fallbackHostId && setups.some((setup) => setup.hostId === fallbackHostId)) {
    return fallbackHostId
  }
  const localSetup = setups.find((setup) => setup.hostId === LOCAL_EXECUTION_HOST_ID)
  if (localSetup) {
    return localSetup.hostId
  }
  const readySetup = setups.find((setup) => setup.setupState === 'ready')
  return (readySetup ?? setups[0]).hostId
}

/** Map host repo IDs to collapsed panes for repository deep links. */
export function buildRepoIdToRepresentative(
  projects: readonly SettingsProject[]
): Map<string, string> {
  const map = new Map<string, string>()
  for (const settingsProject of projects) {
    for (const setup of settingsProject.setups) {
      if (setup.repoId.trim().length > 0) {
        map.set(setup.repoId, settingsProject.representativeRepoId)
      }
    }
  }
  return map
}

/** Which entry, host and setup row a Settings deep link opens. */
export type SettingsProjectHostSelection = {
  selectionKey: string
  hostId: ExecutionHostId
  setupId: string
}

/** Resolve deep links to their exact setup: one host can own several (e.g. Windows + WSL clones). */
export function buildRepoIdToHostSelection(
  projects: readonly SettingsProject[]
): Map<string, SettingsProjectHostSelection> {
  const map = new Map<string, SettingsProjectHostSelection>()
  for (const settingsProject of projects) {
    for (const setup of settingsProject.setups) {
      if (setup.repoId.trim().length > 0 && !map.has(setup.repoId)) {
        map.set(setup.repoId, {
          selectionKey: settingsProject.selectionKey,
          hostId: setup.hostId,
          setupId: setup.id
        })
      }
    }
  }
  return map
}

export function getSettingsTargetHostSelection(
  projects: readonly SettingsProject[],
  repoId: string,
  hostId: ExecutionHostId
): SettingsProjectHostSelection | null {
  for (const settingsProject of projects) {
    const setup = settingsProject.setups.find(
      (candidate) => candidate.repoId === repoId && candidate.hostId === hostId
    )
    if (setup) {
      return { selectionKey: settingsProject.selectionKey, hostId, setupId: setup.id }
    }
  }
  return null
}

/** Repo IDs may contain hyphens; match known IDs longest-first in subsection links. */
export function resolveSettingsTargetRepoId(
  target: { repoId: string | null; sectionId?: string },
  repoIds: Iterable<string>
): string | null {
  if (target.repoId) {
    return target.repoId
  }
  const sectionId = target.sectionId
  if (!sectionId || !sectionId.startsWith('repo-')) {
    return null
  }
  let best: string | null = null
  for (const repoId of repoIds) {
    if (sectionId === `repo-${repoId}` || sectionId.startsWith(`repo-${repoId}-`)) {
      if (best === null || repoId.length > best.length) {
        best = repoId
      }
    }
  }
  return best
}

/** Remove sequentially to avoid interleaved teardown/projection updates; planned hosts have no repo to remove. */
export async function removeSettingsProjectFromAllHosts(
  setups: readonly ProjectHostSetup[],
  removeProject: (
    repoId: string,
    options: { hostId: ExecutionHostId; errorFeedback?: 'toast' | 'silent' }
  ) => Promise<void>
): Promise<void> {
  for (const setup of setups) {
    if (setup.repoId.trim().length > 0) {
      // Surface failures from user-initiated removal.
      await removeProject(setup.repoId, { hostId: setup.hostId, errorFeedback: 'toast' })
    }
  }
}

/** Keep pane rendering and hook loading on the same repo ID and host, including same-ID self-pairs. */
export function getSettingsProjectHostRepo(
  settingsProject: SettingsProject,
  repos: readonly Repo[],
  selectedHostId: ExecutionHostId | undefined,
  selectedSetupId?: string,
  fallbackHostId?: ExecutionHostId
): Repo | undefined {
  const effectiveSetup = getSettingsProjectSelectedSetup(
    settingsProject.setups,
    selectedHostId,
    selectedSetupId,
    fallbackHostId
  )
  if (!effectiveSetup) {
    return undefined
  }
  return (
    repos.find(
      (repo) =>
        repo.id === effectiveSetup.repoId && getRepoExecutionHostId(repo) === effectiveSetup.hostId
    ) ??
    repos.find((repo) => repo.id === effectiveSetup.repoId) ??
    repos.find((repo) => repo.id === settingsProject.representativeRepoId)
  )
}

export function getSettingsProjectSelectedSetup(
  setups: readonly ProjectHostSetup[],
  selectedHostId: ExecutionHostId | undefined,
  selectedSetupId: string | undefined,
  fallbackHostId?: ExecutionHostId
): ProjectHostSetup | undefined {
  const effectiveHostId = resolveEffectiveProjectHost(setups, selectedHostId, fallbackHostId)
  return (
    setups.find((setup) => setup.id === selectedSetupId && setup.hostId === effectiveHostId) ??
    setups.find((setup) => setup.hostId === effectiveHostId)
  )
}
