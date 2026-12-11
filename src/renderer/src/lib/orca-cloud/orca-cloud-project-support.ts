// Multi-repo projects on Orca Cloud (projects on Orca Cloud D8/P3). Once the control plane runs them (it lists
// 'multi-repo', CLOUD_MULTI_REPO), a project with more than one GitHub repository starts on Cloud like any
// other: every repository clones into the sandbox's project folder. Until then, and for a project whose
// extra members aren't repositories Cloud can clone, Orca Cloud shows as unavailable, with the reason,
// wherever Cloud is a target.
import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { orcaCloudProjectCheckouts } from '../../../../shared/project/cloud/project-cloud-checkouts'

/** More than one member: a task folder of repositories (and folders) wherever it runs. */
export function isMultiRepoProject(project: Pick<Project, 'members'> | null | undefined): boolean {
  return (project?.members?.length ?? 0) > 1
}

/** The project a composer or bot selection names: a project id, else the project of a repo id. */
export function resolveSelectedProject(
  projects: readonly Project[],
  setups: readonly Pick<ProjectHostSetup, 'repoId' | 'projectId'>[],
  selectedId: string | null | undefined
): Project | null {
  if (!selectedId) {
    return null
  }
  const direct = projects.find((entry) => entry.id === selectedId)
  if (direct) {
    return direct
  }
  const setup = setups.find((entry) => entry.repoId === selectedId)
  const viaSetup = setup ? projects.find((entry) => entry.id === setup.projectId) : undefined
  return viaSetup ?? projects.find((entry) => entry.sourceRepoIds.includes(selectedId)) ?? null
}

export function orcaCloudMultiRepoReason(t: Translate = translate): string {
  return t('orcaCloud.runOn.multiRepoUnavailable', 'Orca Cloud can’t run multi-repo projects yet')
}

// One answer per session window: the control plane's flag changes only with a deploy.
const MULTI_REPO_TTL_MS = 60_000
let multiRepoAnswer: { value: boolean; at: number } | null = null
let multiRepoPending: Promise<boolean> | null = null

function readMultiRepoAvailable(): Promise<boolean> {
  const api = window.api?.orcaCloudProjects
  if (!api?.multiRepoAvailable) {
    return Promise.resolve(false)
  }
  multiRepoPending ??= api
    .multiRepoAvailable()
    .catch(() => false)
    .then((value) => {
      multiRepoAnswer = { value, at: Date.now() }
      return value
    })
    .finally(() => {
      multiRepoPending = null
    })
  return multiRepoPending
}

/** The control plane runs multi-repo projects. False until it says so (an older one never does). */
export function useOrcaCloudMultiRepoAvailable(enabled = true): boolean {
  const [value, setValue] = useState(() => multiRepoAnswer?.value ?? false)
  useEffect(() => {
    if (!enabled) {
      return
    }
    if (multiRepoAnswer && Date.now() - multiRepoAnswer.at < MULTI_REPO_TTL_MS) {
      setValue(multiRepoAnswer.value)
      return
    }
    let cancelled = false
    void readMultiRepoAvailable().then((next) => {
      if (!cancelled) {
        setValue(next)
      }
    })
    return () => {
      cancelled = true
    }
  }, [enabled])
  return value
}

const NO_PROJECTS: Project[] = []
const NO_SETUPS: ProjectHostSetup[] = []
const NO_REPOS: Repo[] = []

/** The selected project when it is multi-repo, with its repositories as Cloud clones them (or null). */
export function useSelectedMultiRepoProject(selectedId: string | null | undefined): {
  project: Project | null
  checkouts: ReturnType<typeof orcaCloudProjectCheckouts>
} {
  // Stable empties: a partial store (tests, the web client before its first load) has no slices yet.
  const projects = useAppStore((state) => state.projects ?? NO_PROJECTS)
  const setups = useAppStore((state) => state.projectHostSetups ?? NO_SETUPS)
  const repos = useAppStore((state) => state.repos ?? NO_REPOS)
  return useMemo(() => {
    const project = resolveSelectedProject(projects, setups, selectedId)
    return isMultiRepoProject(project)
      ? { project, checkouts: orcaCloudProjectCheckouts(project!, repos) }
      : { project: null, checkouts: null }
  }, [projects, repos, setups, selectedId])
}

/** Why Orca Cloud can't run the selected project, or null when it can. */
export function useOrcaCloudProjectUnavailableReason(
  selectedId: string | null | undefined
): string | null {
  const t = useTranslate()
  const { project, checkouts } = useSelectedMultiRepoProject(selectedId)
  const multiRepo = useOrcaCloudMultiRepoAvailable(project !== null)
  if (!project) {
    return null
  }
  // Every member a GitHub repository Cloud can clone, on a control plane that runs them.
  return multiRepo && checkouts ? null : orcaCloudMultiRepoReason(t)
}

/**
 * Why a Cloud bot can't use the selected project: bots still run one repository (their placement is the
 * bot-sharing work's), so a multi-repo project stays unavailable there whatever the control plane runs.
 */
export function useOrcaCloudSingleRepoReason(selectedId: string | null | undefined): string | null {
  const t = useTranslate()
  const { project } = useSelectedMultiRepoProject(selectedId)
  return project ? orcaCloudMultiRepoReason(t) : null
}

/** A multi-repo project starting on Cloud: its first repository stands for the GitHub access check. */
export function useOrcaCloudMultiRepoAccessUrl(
  selectedId: string | null | undefined
): string | null {
  const { checkouts } = useSelectedMultiRepoProject(selectedId)
  const multiRepo = useOrcaCloudMultiRepoAvailable(checkouts !== null)
  return multiRepo ? (checkouts?.[0]?.url ?? null) : null
}
