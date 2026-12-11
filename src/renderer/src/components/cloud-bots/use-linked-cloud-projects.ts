// Desktop projects linked to Orca Cloud, by their Cloud project id. A Cloud project is an environment
// with the same id, so a Cloud bot's environment names its project (projects on Orca Cloud, D1/D11).
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { orcaCloudProjectIdOf } from '../../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../../shared/project/project-types'

export function linkedCloudProjects<T extends Pick<Project, 'cloudTarget'>>(
  projects: readonly T[]
): Map<string, T> {
  const byCloudId = new Map<string, T>()
  for (const project of projects) {
    const cloudId = orcaCloudProjectIdOf(project)
    if (cloudId && !byCloudId.has(cloudId)) {
      byCloudId.set(cloudId, project)
    }
  }
  return byCloudId
}

export function useLinkedCloudProjects(): {
  ids: ReadonlySet<string>
  byCloudId: ReadonlyMap<string, Project>
} {
  const projects = useAppStore((state) => state.projects)
  return useMemo(() => {
    const byCloudId = linkedCloudProjects(projects)
    return { ids: new Set(byCloudId.keys()), byCloudId }
  }, [projects])
}
