// A Cloud workspace started from a project linked to Orca Cloud boots from that Cloud project
// (its repos, variables and build), so its create names the project's `cloudProjectId`.
import { orcaCloudProjectIdOf } from '../../../shared/project/cloud/project-cloud-link'
import { projectMatchesRepo } from '../../../shared/project/project-repo-match'
import type { CloudProjectStore } from './cloud-project-service'

let source: Pick<CloudProjectStore, 'getProjects' | 'getRepos'> | null = null

/** Main's project store, set when Orca Cloud's project handlers are registered. */
export function setCloudProjectLinkSource(
  next: Pick<CloudProjectStore, 'getProjects' | 'getRepos'> | null
): void {
  source = next
}

export function linkedCloudProjectId(context: {
  projectId?: string
  repoPath: string
}): string | null {
  if (!source) {
    return null
  }
  const projects = source.getProjects()
  const named = context.projectId
    ? projects.find((project) => project.id === context.projectId)
    : undefined
  if (named) {
    return orcaCloudProjectIdOf(named)
  }
  const repo = source.getRepos().find((entry) => entry.path === context.repoPath)
  const project = repo
    ? projects.find(
        (entry) =>
          projectMatchesRepo(entry, repo.id) ||
          (entry.members ?? []).some((member) => member.repoId === repo.id)
      )
    : undefined
  return orcaCloudProjectIdOf(project)
}
