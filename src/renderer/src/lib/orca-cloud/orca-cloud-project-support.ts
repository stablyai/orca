// Orca Cloud runs one repository per workspace until multi-repo projects land on Cloud: a project with
// more than one repository shows Orca Cloud as unavailable, with the reason, wherever Cloud is a target.
import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Project, ProjectHostSetup } from '../../../../shared/project/project-types'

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

/** Why Orca Cloud can't run the selected project, or null when it can. */
export function useOrcaCloudProjectUnavailableReason(
  selectedId: string | null | undefined
): string | null {
  const t = useTranslate()
  const projects = useAppStore((state) => state.projects)
  const setups = useAppStore((state) => state.projectHostSetups)
  return useMemo(
    () =>
      isMultiRepoProject(resolveSelectedProject(projects, setups, selectedId))
        ? orcaCloudMultiRepoReason(t)
        : null,
    [projects, setups, selectedId, t]
  )
}
