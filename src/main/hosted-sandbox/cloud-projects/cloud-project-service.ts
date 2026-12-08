// A desktop Project on Orca Cloud: link (create, or adopt the Cloud project for the same repository),
// keep Cloud's repos, plain variables and declared secret names in step with the desktop, and write
// project-scope values. Main only; a value passes through to Orca Cloud and is never kept or logged.
import type {
  OrcaCloudProjectError,
  OrcaCloudProjectStatus,
  OrcaCloudProjectVariables
} from '../../../shared/hosted-sandbox/cloud-project-api'
import { CLOUD_PROJECT_VARIABLE_NAME } from '../../../shared/hosted-sandbox/cloud-project-wire'
import { cloudProjectError } from '../../../shared/hosted-sandbox/cloud-project-errors'
import { cloudSecretValueError } from '../../../shared/cloud-secrets/cloud-secret-rules'
import {
  adoptCloudProjectConfig,
  cloudProjectPatch,
  desiredCloudProject,
  findLinkableCloudProject,
  orcaCloudProjectIdOf,
  withOrcaCloudLink,
  withoutOrcaCloudLink
} from '../../../shared/project/cloud/project-cloud-link'
import type { Project, ProjectUpdateArgs } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  HostedEnvironmentRequestError,
  HostedEnvironmentUserError
} from '../environments/hosted-environment-http'
import type { CloudProjectClient } from './cloud-project-client'

export type CloudProjectStore = {
  getProjects(): Project[]
  getRepos(): Repo[]
  updateProject(id: string, updates: ProjectUpdateArgs['updates']): Project | null
}

export type CloudProjectService = ReturnType<typeof createCloudProjectService>

const AVAILABLE_TTL_MS = 10 * 60_000
const UNAVAILABLE_TTL_MS = 30_000
const SYNC_DEBOUNCE_MS = 1_500

function userError(code: string, reason: string): HostedEnvironmentUserError {
  return new HostedEnvironmentUserError(code, reason, cloudProjectError(code, reason).message)
}

function isNotFound(error: unknown): boolean {
  return error instanceof HostedEnvironmentRequestError && error.status === 404
}

export function createCloudProjectService(deps: {
  /** Throws `not_configured` when this build has no control plane. */
  client: () => CloudProjectClient
  isConfigured: () => boolean
  store: CloudProjectStore
  /** The store changed under the renderer (link, unlink, adopted variables). */
  onProjectChanged: () => void
  now?: () => number
}) {
  const now = deps.now ?? Date.now
  let availability: { value: boolean; at: number } | null = null
  const lastErrors = new Map<string, OrcaCloudProjectError>()
  const queues = new Map<string, Promise<unknown>>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const projectOf = (projectId: string): Project => {
    const project = deps.store.getProjects().find((entry) => entry.id === projectId)
    if (!project) {
      throw userError('not_found', 'project_not_found')
    }
    return project
  }

  /** GET /v1/cloud-projects; a 404 means the control plane doesn't serve Cloud projects (flag off). */
  const listProjects = async (): Promise<Awaited<ReturnType<CloudProjectClient['list']>>> => {
    try {
      const listed = await deps.client().list()
      availability = { value: true, at: now() }
      return listed
    } catch (error) {
      if (isNotFound(error)) {
        availability = { value: false, at: now() }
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
    if (availability && now() - availability.at < ttl) {
      return availability.value
    }
    try {
      await listProjects()
      return true
    } catch {
      availability = { value: false, at: now() }
      return false
    }
  }

  async function status(projectId: string): Promise<OrcaCloudProjectStatus> {
    const project = projectOf(projectId)
    const linkedId = orcaCloudProjectIdOf(project)
    const desired = desiredCloudProject(project, deps.store.getRepos())
    if (!linkedId) {
      if (!desired.ok) {
        return { state: 'refused', refusal: desired.refusal }
      }
      const listed = await listProjects()
      const match = findLinkableCloudProject(
        listed.projects,
        desired.desired.repos[0]!,
        project.displayName
      )
      return {
        state: 'unlinked',
        match: match ? { id: match.id, name: match.name } : null,
        canAdmin: listed.canAdmin
      }
    }
    let detail: Awaited<ReturnType<CloudProjectClient['get']>>
    try {
      detail = await deps.client().get(linkedId)
    } catch (error) {
      if (!isNotFound(error)) {
        throw error
      }
      await listProjects()
      return { state: 'missing', projectId: linkedId }
    }
    if (!desired.ok) {
      return { state: 'refused', refusal: desired.refusal, linkedProjectId: linkedId }
    }
    const pending = cloudProjectPatch(desired.desired, detail.project) !== null
    const lastError = lastErrors.get(projectId)
    return {
      state: 'linked',
      project: {
        id: detail.project.id,
        name: detail.project.name,
        repos: detail.project.repos.map((repo) => repo.fullName ?? repo.url)
      },
      canAdmin: detail.canAdmin,
      sync: !pending
        ? { state: 'in-sync' }
        : detail.canAdmin
          ? { state: 'pending', ...(lastError ? { error: lastError } : {}) }
          : { state: 'read-only' },
      localOnlyNames: desired.desired.localOnlyNames
    }
  }

  /** One sync per project at a time; a 409 stale_revision refetches and reapplies once. */
  async function pushOnce(projectId: string): Promise<void> {
    const project = projectOf(projectId)
    const linkedId = orcaCloudProjectIdOf(project)
    const desired = desiredCloudProject(project, deps.store.getRepos())
    if (!linkedId || !desired.ok) {
      return
    }
    for (let attempt = 0; ; attempt++) {
      const detail = await deps.client().get(linkedId)
      const patch = cloudProjectPatch(desired.desired, detail.project)
      if (!patch || !detail.canAdmin) {
        return
      }
      try {
        await deps.client().update(linkedId, patch)
        return
      } catch (error) {
        const stale =
          error instanceof HostedEnvironmentRequestError && error.reason === 'stale_revision'
        if (!stale || attempt > 0) {
          throw error
        }
      }
    }
  }

  function sync(projectId: string): Promise<OrcaCloudProjectStatus> {
    const previous = queues.get(projectId) ?? Promise.resolve()
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await pushOnce(projectId)
          lastErrors.delete(projectId)
        } catch (error) {
          const code = error instanceof HostedEnvironmentRequestError ? error.code : 'unavailable'
          const reason = error instanceof HostedEnvironmentRequestError ? error.reason : null
          lastErrors.set(projectId, cloudProjectError(code, reason))
          throw error
        }
        return status(projectId)
      })
    queues.set(projectId, run)
    void run
      .finally(() => queues.get(projectId) === run && queues.delete(projectId))
      .catch(() => undefined)
    return run
  }

  function scheduleSync(projectId: string): void {
    clearTimeout(timers.get(projectId))
    const timer = setTimeout(() => {
      timers.delete(projectId)
      sync(projectId).catch((error: unknown) => {
        const code = error instanceof HostedEnvironmentRequestError ? error.code : 'unexpected'
        const reason = error instanceof HostedEnvironmentRequestError ? (error.reason ?? '') : ''
        console.warn(`[cloud-projects] sync failed for a linked project (${code} ${reason})`)
      })
    }, SYNC_DEBOUNCE_MS)
    timer.unref?.()
    timers.set(projectId, timer)
  }

  async function link(projectId: string): Promise<OrcaCloudProjectStatus> {
    const project = projectOf(projectId)
    if (orcaCloudProjectIdOf(project)) {
      return sync(projectId)
    }
    const desired = desiredCloudProject(project, deps.store.getRepos())
    if (!desired.ok) {
      throw userError('invalid_request', desired.refusal)
    }
    const listed = await listProjects()
    const match = findLinkableCloudProject(
      listed.projects,
      desired.desired.repos[0]!,
      project.displayName
    )
    if (match) {
      const adopted = adoptCloudProjectConfig(project.config, match)
      deps.store.updateProject(projectId, {
        cloudTarget: withOrcaCloudLink(project.cloudTarget, match),
        ...(adopted ? { config: adopted } : {})
      })
    } else {
      if (!listed.canAdmin) {
        throw userError('forbidden', 'admin_required')
      }
      const { repos, envVars, secrets } = desired.desired
      const created = await deps.client().create({
        name: project.displayName.trim().slice(0, 80) || 'Project',
        repos: repos.map((repo) => ({ url: repo.url, defaultBranch: repo.defaultBranch ?? null })),
        envVars,
        secrets
      })
      deps.store.updateProject(projectId, {
        cloudTarget: withOrcaCloudLink(project.cloudTarget, created)
      })
    }
    deps.onProjectChanged()
    return sync(projectId)
  }

  async function unlink(projectId: string): Promise<OrcaCloudProjectStatus> {
    const project = projectOf(projectId)
    if (project.cloudTarget) {
      deps.store.updateProject(projectId, {
        cloudTarget: withoutOrcaCloudLink(project.cloudTarget)
      })
      lastErrors.delete(projectId)
      deps.onProjectChanged()
    }
    return status(projectId)
  }

  const linkedIdOf = (projectId: string): string => {
    const linkedId = orcaCloudProjectIdOf(projectOf(projectId))
    if (!linkedId) {
      throw userError('not_found', 'cloud_project_not_found')
    }
    return linkedId
  }

  async function variables(projectId: string): Promise<OrcaCloudProjectVariables> {
    const view = await deps.client().variables(linkedIdOf(projectId))
    return { variables: view.variables, canWriteProject: view.canWrite.project }
  }

  async function setVariable(
    projectId: string,
    name: string,
    value: string
  ): Promise<{ name: string }> {
    if (!CLOUD_PROJECT_VARIABLE_NAME.test(name)) {
      throw userError('invalid_request', 'invalid_name')
    }
    const refused = cloudSecretValueError(name, value)
    if (refused) {
      throw userError('invalid_request', refused)
    }
    await deps.client().putVariable(linkedIdOf(projectId), name, value)
    return { name }
  }

  async function removeVariable(projectId: string, name: string): Promise<{ name: string }> {
    if (!CLOUD_PROJECT_VARIABLE_NAME.test(name)) {
      throw userError('invalid_request', 'invalid_name')
    }
    try {
      await deps.client().deleteVariable(linkedIdOf(projectId), name)
    } catch (error) {
      // Already gone is what the person asked for.
      if (!isNotFound(error)) {
        throw error
      }
    }
    return { name }
  }

  return {
    isAvailable,
    status,
    link,
    unlink,
    sync,
    scheduleSync,
    variables,
    setVariable,
    removeVariable
  }
}
