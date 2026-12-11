// Whether this build's control plane serves Cloud projects, and what it runs (multi-repo projects, P3),
// from GET /v1/cloud-projects. Cached: a yes for 10 minutes, a no for 30 seconds.
import { cloudProjectError } from '../../../shared/hosted-sandbox/cloud-project-errors'
import { CLOUD_PROJECT_FEATURE_MULTI_REPO } from '../../../shared/hosted-sandbox/cloud-project-wire'
import type { OrcaCloudProjectOptions } from '../../../shared/project/cloud/project-cloud-link'
import {
  HostedEnvironmentRequestError,
  HostedEnvironmentUserError
} from '../environments/hosted-environment-http'
import type { CloudProjectClient } from './cloud-project-client'

const AVAILABLE_TTL_MS = 10 * 60_000
const UNAVAILABLE_TTL_MS = 30_000

export function userError(code: string, reason: string): HostedEnvironmentUserError {
  return new HostedEnvironmentUserError(code, reason, cloudProjectError(code, reason).message)
}

export function isNotFound(error: unknown): boolean {
  return error instanceof HostedEnvironmentRequestError && error.status === 404
}

export function createCloudProjectAvailability(deps: {
  client: () => CloudProjectClient
  isConfigured: () => boolean
  now: () => number
}) {
  let availability: { value: boolean; at: number } | null = null
  // What the last list said the control plane runs; none until it answers (older ones never list any).
  let features: readonly string[] = []

  /** GET /v1/cloud-projects; a 404 means the control plane doesn't serve Cloud projects (flag off). */
  async function listProjects(): Promise<Awaited<ReturnType<CloudProjectClient['list']>>> {
    try {
      const listed = await deps.client().list()
      availability = { value: true, at: deps.now() }
      features = listed.features ?? []
      return listed
    } catch (error) {
      if (isNotFound(error)) {
        availability = { value: false, at: deps.now() }
        throw userError('unavailable', 'cloud_projects_unavailable')
      }
      throw error
    }
  }

  async function isAvailable(): Promise<boolean> {
    if (!deps.isConfigured()) {
      return false
    }
    const ttl = availability?.value ? AVAILABLE_TTL_MS : UNAVAILABLE_TTL_MS
    if (availability && deps.now() - availability.at < ttl) {
      return availability.value
    }
    try {
      await listProjects()
      return true
    } catch {
      availability = { value: false, at: deps.now() }
      return false
    }
  }

  /** How a project fits on Cloud as of the last list (link, status and sync all read this). */
  const options = (): OrcaCloudProjectOptions => ({
    multiRepo: features.includes(CLOUD_PROJECT_FEATURE_MULTI_REPO)
  })

  return {
    listProjects,
    isAvailable,
    options,
    /** The control plane runs multi-repo projects (it lists the feature); cached as `isAvailable` is. */
    multiRepoAvailable: async () => (await isAvailable()) && options().multiRepo === true
  }
}
