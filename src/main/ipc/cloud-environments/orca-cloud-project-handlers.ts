// IPC for window.api.orcaCloudProjects: a desktop Project's Orca Cloud host. Every call answers a
// Result. Desktop IPC only (no runtime RPC method), so paired clients and teammates never reach it.
import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { OrcaCloudProjectResult } from '../../../shared/hosted-sandbox/cloud-project-api'
import { cloudProjectError } from '../../../shared/hosted-sandbox/cloud-project-errors'
import {
  CLOUD_PROJECT_MAX_VARIABLE_VALUE_BYTES,
  CLOUD_PROJECT_VARIABLE_SCOPES
} from '../../../shared/hosted-sandbox/cloud-project-wire'
import { installHostedEnvironmentService } from '../../hosted-sandbox/environments/hosted-environment-install'
import {
  HostedEnvironmentRequestError,
  HostedEnvironmentUserError
} from '../../hosted-sandbox/environments/hosted-environment-http'
import {
  createCloudProjectClient,
  type CloudProjectClient
} from '../../hosted-sandbox/cloud-projects/cloud-project-client'
import {
  createCloudProjectService,
  isNotFound,
  type CloudProjectStore
} from '../../hosted-sandbox/cloud-projects/cloud-project-service'
import { setCloudProjectChangeListener } from '../../hosted-sandbox/cloud-projects/cloud-project-change-hook'
import { setCloudProjectStartSupport } from '../../hosted-sandbox/cloud-projects/cloud-project-multi-repo-start'
import { setCloudProjectLinkSource } from '../../hosted-sandbox/cloud-projects/cloud-project-create-link'
import { createCloudProjectWorkspaceTarget } from '../../hosted-sandbox/cloud-projects/cloud-project-workspace-target'
import { orcaCloudSandboxIdFor } from '../../hosted-sandbox/orca-cloud-sandbox-id'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { notifyReposChanged } from '../repos/repos-changed-notification'
import { sendToTrustedUIRenderer } from '../ui'

const ProjectId = lazyZodSchema(() => z.string().min(1).max(512))
const RuntimeEnvironmentId = lazyZodSchema(() => z.string().min(1).max(256))
const Name = lazyZodSchema(() => z.string().min(1).max(128))
// Absent: project scope. The client checks the sandbox id's shape before it builds a URL.
const Target = lazyZodSchema(() =>
  z
    .strictObject({
      scope: z.enum(CLOUD_PROJECT_VARIABLE_SCOPES),
      sandboxId: z.string().min(1).max(64).optional()
    })
    .optional()
)
// Bytes are checked again in main's rules; this bounds the IPC payload.
const Value = lazyZodSchema(() => z.string().max(CLOUD_PROJECT_MAX_VARIABLE_VALUE_BYTES * 4))

const CHANNELS = [
  'orcaCloudProjects:isAvailable',
  'orcaCloudProjects:multiRepoAvailable',
  'orcaCloudProjects:status',
  'orcaCloudProjects:link',
  'orcaCloudProjects:unlink',
  'orcaCloudProjects:sync',
  'orcaCloudProjects:variables',
  'orcaCloudProjects:setVariable',
  'orcaCloudProjects:removeVariable',
  'orcaCloudProjects:workspaceTarget'
] as const

async function result<T>(work: () => Promise<T>): Promise<OrcaCloudProjectResult<T>> {
  try {
    return { ok: true, data: await work() }
  } catch (error) {
    if (error instanceof HostedEnvironmentUserError) {
      return {
        ok: false,
        error: {
          code: error.code,
          ...(error.reason ? { reason: error.reason } : {}),
          message: error.message
        }
      }
    }
    if (error instanceof HostedEnvironmentRequestError) {
      return { ok: false, error: cloudProjectError(error.code, error.reason) }
    }
    console.warn(
      '[cloud-projects] unexpected failure:',
      error instanceof Error ? error.name : 'unknown'
    )
    return { ok: false, error: cloudProjectError('unavailable') }
  }
}

function invalid<T>(field: string): OrcaCloudProjectResult<T> {
  return { ok: false, error: cloudProjectError('invalid_request', field) }
}

let registered = false

/** Idempotent. `store` is main's project store; the link lives on its `Project.cloudTarget`. */
export function registerOrcaCloudProjectHandlers(store: CloudProjectStore): void {
  if (registered) {
    return
  }
  registered = true
  let client: { value: CloudProjectClient | null } | null = null
  const resolveClient = (): CloudProjectClient | null => {
    if (!client) {
      const config = installHostedEnvironmentService().controlPlane()
      client = {
        value: config
          ? createCloudProjectClient({
              baseUrl: config.controlPlaneUrl,
              getAccessToken: config.getAccessToken,
              fetch: config.fetch
            })
          : null
      }
    }
    return client.value
  }
  const requireClient = (): CloudProjectClient => {
    const value = resolveClient()
    if (!value) {
      throw new HostedEnvironmentRequestError('not_configured', null, 'Orca Cloud is not set up.')
    }
    return value
  }
  const service = createCloudProjectService({
    isConfigured: () => resolveClient() !== null,
    client: requireClient,
    store,
    onProjectChanged: () => {
      notifyReposChanged(null)
      sendToTrustedUIRenderer('repos:changed', undefined)
    }
  })
  const workspaces = createCloudProjectWorkspaceTarget({
    client: requireClient,
    store,
    sandboxIdFor: (runtimeEnvironmentId) =>
      orcaCloudSandboxIdFor(getAppEnvironment().getPath('userData'), runtimeEnvironmentId),
    isNotFound
  })
  setCloudProjectChangeListener((projectId) => service.scheduleSync(projectId))
  setCloudProjectLinkSource(store)
  setCloudProjectStartSupport({
    getProjects: () => store.getProjects(),
    getRepos: () => store.getRepos(),
    multiRepoAvailable: () => service.multiRepoAvailable(),
    link: (projectId) => service.link(projectId)
  })
  for (const channel of CHANNELS) {
    ipcMain.removeHandler(channel)
  }

  ipcMain.handle('orcaCloudProjects:isAvailable', () => service.isAvailable())
  ipcMain.handle('orcaCloudProjects:multiRepoAvailable', () => service.multiRepoAvailable())
  const byProject = (
    channel: (typeof CHANNELS)[number],
    run: (projectId: string) => Promise<unknown>
  ): void => {
    ipcMain.handle(channel, (_event, projectId: unknown) => {
      const id = ProjectId.safeParse(projectId)
      return id.success ? result(() => run(id.data)) : invalid('project_id')
    })
  }
  byProject('orcaCloudProjects:status', service.status)
  byProject('orcaCloudProjects:link', service.link)
  byProject('orcaCloudProjects:unlink', service.unlink)
  byProject('orcaCloudProjects:sync', service.sync)
  byProject('orcaCloudProjects:variables', service.variables)

  ipcMain.handle(
    'orcaCloudProjects:setVariable',
    (_event, projectId: unknown, name: unknown, value: unknown, target: unknown) => {
      const id = ProjectId.safeParse(projectId)
      const key = Name.safeParse(name)
      const secret = Value.safeParse(value)
      const where = Target.safeParse(target)
      if (!id.success || !key.success || !secret.success || !where.success) {
        return invalid(
          !id.success
            ? 'project_id'
            : !key.success
              ? 'invalid_name'
              : !where.success
                ? 'invalid_scope'
                : 'value_too_large'
        )
      }
      return result(() => service.setVariable(id.data, key.data, secret.data, where.data))
    }
  )
  ipcMain.handle(
    'orcaCloudProjects:removeVariable',
    (_event, projectId: unknown, name: unknown, target: unknown) => {
      const id = ProjectId.safeParse(projectId)
      const key = Name.safeParse(name)
      const where = Target.safeParse(target)
      if (!id.success || !key.success || !where.success) {
        return invalid(!id.success ? 'project_id' : !key.success ? 'invalid_name' : 'invalid_scope')
      }
      return result(() => service.removeVariable(id.data, key.data, where.data))
    }
  )
  ipcMain.handle(
    'orcaCloudProjects:workspaceTarget',
    (_event, runtimeEnvironmentId: unknown, worktreeId: unknown) => {
      const env = RuntimeEnvironmentId.safeParse(runtimeEnvironmentId)
      const worktree = ProjectId.safeParse(worktreeId)
      if (!env.success || !worktree.success) {
        return invalid(env.success ? 'worktree_id' : 'runtime_environment_id')
      }
      return result(() => workspaces.workspaceTarget(env.data, worktree.data))
    }
  )
}
