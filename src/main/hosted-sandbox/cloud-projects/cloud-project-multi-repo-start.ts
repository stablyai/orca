// Starting a Cloud workspace from a multi-repo project (projects on Orca Cloud D8/P3). The create names
// the project's Cloud project and every repository's folder (project-cloud-checkouts.ts), so the project
// must be linked first, and the control plane must run multi-repo projects (CLOUD_MULTI_REPO). Before
// either holds, the start stops here with the reason instead of starting (and billing) a sandbox that
// could only hold one of the repositories.
import {
  ephemeralVmFailure,
  type EphemeralVmFailure
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import {
  isMultiRepoProject,
  orcaCloudProjectCheckouts,
  type OrcaCloudProjectCheckout
} from '../../../shared/project/cloud/project-cloud-checkouts'
import { orcaCloudProjectIdOf } from '../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'

type StartSupport = {
  getProjects(): Project[]
  getRepos(): Repo[]
  multiRepoAvailable(): Promise<boolean>
  /** Links the project to its Cloud project (creates it when none matches); throws a user-facing error. */
  link(projectId: string): Promise<unknown>
}

let support: StartSupport | null = null

/** Main's project store and Cloud project service, set when their handlers are registered. */
export function setCloudProjectStartSupport(next: StartSupport | null): void {
  support = next
}

const projectNamed = (projectId: string | undefined): Project | undefined =>
  projectId ? support?.getProjects().find((entry) => entry.id === projectId) : undefined

/** The project is multi-repo (more than one git member): it starts only through this path. */
export function isOrcaCloudMultiRepoStart(projectId: string | undefined): boolean {
  return isMultiRepoProject(projectNamed(projectId))
}

/**
 * Null when a multi-repo project can start on Cloud now (linked, and the control plane runs them),
 * else why not. Links it when it isn't yet, as turning Orca Cloud on in Project Settings would.
 */
export async function prepareOrcaCloudMultiRepoStart(
  projectId: string | undefined
): Promise<EphemeralVmFailure | null> {
  const project = projectNamed(projectId)
  if (!support || !project || !(await support.multiRepoAvailable())) {
    return ephemeralVmFailure('cloudMultiRepoUnavailable')
  }
  if (!orcaCloudProjectCheckouts(project, support.getRepos())) {
    return ephemeralVmFailure('cloudMultiRepoNotGithub')
  }
  if (!orcaCloudProjectIdOf(project)) {
    try {
      await support.link(project.id)
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  // Linked by now, unless the link raced an unlink: the create can't name a Cloud project without it.
  return orcaCloudProjectIdOf(projectNamed(projectId))
    ? null
    : ephemeralVmFailure('cloudUnavailable')
}

/** The folders a multi-repo create clones (first is the workspace's repo); null for one repository. */
export function orcaCloudCreateCheckouts(
  projectId: string | undefined
): OrcaCloudProjectCheckout[] | null {
  const project = projectNamed(projectId)
  return project && support ? orcaCloudProjectCheckouts(project, support.getRepos()) : null
}
