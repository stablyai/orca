import type { NetworkProxySettings } from '#shared/network/network-proxy'
import {
  preferProjectProxy,
  type ProjectProxySettings
} from '#shared/network/project-proxy'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getHostProjectProxyStore } from './host-project-proxy-store'

export type ProjectProxyLookupStore = {
  getProjectHostSetups(): readonly { projectId: string; repoId: string }[]
}

export function projectIdForRepo(
  store: ProjectProxyLookupStore | undefined,
  repoId: string | undefined
): string | undefined {
  if (!store || !repoId) {
    return undefined
  }
  return store.getProjectHostSetups().find((setup) => setup.repoId === repoId)?.projectId
}

export async function resolveProjectProxySettings(
  projectId: string | undefined
): Promise<ProjectProxySettings | null> {
  if (!projectId) {
    return null
  }
  return getHostProjectProxyStore().get(projectId)
}

export async function resolveProjectProxySettingsForRepo(
  store: ProjectProxyLookupStore | undefined,
  repoId: string | undefined
): Promise<ProjectProxySettings | null> {
  return resolveProjectProxySettings(projectIdForRepo(store, repoId))
}

export async function resolveProjectProxySettingsForWorktree(
  store: ProjectProxyLookupStore | undefined,
  worktreeId: string | undefined
): Promise<ProjectProxySettings | null> {
  if (!worktreeId) {
    return null
  }
  return resolveProjectProxySettingsForRepo(store, getRepoIdFromWorktreeId(worktreeId))
}

/** Project proxy wins for project-context traffic; otherwise the global proxy applies. */
export function effectiveProxySettings(
  projectProxy: ProjectProxySettings | null | undefined,
  globalSettings: NetworkProxySettings | null | undefined
): NetworkProxySettings | undefined {
  return preferProjectProxy(projectProxy, globalSettings)
}
