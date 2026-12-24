import { projectMatchesRepo } from '../../../../../shared/project/project-repo-match'
import type { AppState } from '@/store/types'

export type LocalRuntimeProjectLookup = (
  projectId: string,
  repoId: string
) => NonNullable<AppState['projects']>[number] | undefined

/** Pre-index project array once per pass while preserving exact Array.prototype.find precedence. */
export function createLocalRuntimeProjectLookup(
  projects: AppState['projects'] | undefined
): LocalRuntimeProjectLookup {
  if (!projects || projects.length === 0) {
    return () => undefined
  }
  const firstByKey = new Map<
    string,
    { project: NonNullable<AppState['projects']>[number]; index: number }
  >()
  for (let index = 0; index < projects.length; index += 1) {
    const project = projects[index]
    if (!firstByKey.has(project.id)) {
      firstByKey.set(project.id, { project, index })
    }
    for (const sourceRepoId of project.sourceRepoIds ?? []) {
      if (!firstByKey.has(sourceRepoId)) {
        firstByKey.set(sourceRepoId, { project, index })
      }
    }
  }
  return (projectId, repoId) => {
    const byProject = firstByKey.get(projectId)
    const byRepo = firstByKey.get(repoId)
    if (!byProject) {
      return byRepo?.project
    }
    if (!byRepo) {
      return byProject.project
    }
    return byProject.index <= byRepo.index ? byProject.project : byRepo.project
  }
}

export function getLocalRuntimeProject(
  state: Pick<AppState, 'projects'>,
  projectId: string,
  repoId: string
) {
  return state.projects?.find(
    (entry) => entry.id === projectId || projectMatchesRepo(entry, repoId)
  )
}
