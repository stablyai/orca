// A linked project's repos, variables or declared secrets changed on this desktop: Orca Cloud's copy
// follows. Zero-cost until Orca Cloud is wired (headless hosts never register a listener).
import type { Project } from '../../../shared/project/project-types'
import { orcaCloudProjectIdOf } from '../../../shared/project/cloud/project-cloud-link'

let listener: ((projectId: string) => void) | null = null

export function setCloudProjectChangeListener(next: ((projectId: string) => void) | null): void {
  listener = next
}

export function noteProjectUpdatedForCloud(project: Project | null | undefined): void {
  if (project && listener && orcaCloudProjectIdOf(project)) {
    listener(project.id)
  }
}
