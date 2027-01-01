import { z } from 'zod'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { projectProxyToNetworkSettings } from '#shared/network/project-proxy'
import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-runtime-contract'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { projectIdForRepo, type ProjectProxyLookupStore } from './project-proxy-resolution'
import { getHostProjectProxyStore } from './host-project-proxy-store'

export type ProjectProxyOwnerResolver = (
  owner: ManagedBrowserProfileOwner
) => Promise<NetworkProxySettings | null>

const ProjectHostSetupListSchema = z.array(
  z.object({ projectId: z.string(), repoId: z.string() }).passthrough()
)
const ProjectProxySettingsSchema = z
  .object({
    httpProxyUrl: z.string().optional(),
    httpProxyBypassRules: z.string().optional()
  })
  .nullable()

/** In-process (main owns the store): read the host-local project proxy file directly. */
export function createLocalProjectProxySettingsResolver(
  store: ProjectProxyLookupStore
): ProjectProxyOwnerResolver {
  return async (owner) => {
    const repoId = owner.kind === 'repo' ? owner.id : getRepoIdFromWorktreeId(owner.id)
    const projectId = projectIdForRepo(store, repoId)
    if (!projectId) {
      return null
    }
    return projectProxyToNetworkSettings(await getHostProjectProxyStore().get(projectId))
  }
}

/**
 * Backend-owned mode: the store and the proxy file live in the backend process, so resolve
 * project ownership and settings through the backend core IPC bridge.
 */
export function createBackendProjectProxySettingsResolver(
  callRuntimeControl: (method: string, params: unknown) => Promise<unknown>
): ProjectProxyOwnerResolver {
  return async (owner) => {
    const repoId = owner.kind === 'repo' ? owner.id : getRepoIdFromWorktreeId(owner.id)
    if (!repoId) {
      return null
    }
    const setups = ProjectHostSetupListSchema.safeParse(
      await callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
        channel: 'projectHostSetups:list',
        senderId: 0,
        args: []
      })
    )
    const projectId = setups.success
      ? setups.data.find((setup) => setup.repoId === repoId)?.projectId
      : undefined
    if (!projectId) {
      return null
    }
    const settings = ProjectProxySettingsSchema.safeParse(
      await callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
        channel: 'projects:getProxySettings',
        senderId: 0,
        args: [{ projectId }]
      })
    )
    return settings.success ? projectProxyToNetworkSettings(settings.data) : null
  }
}
