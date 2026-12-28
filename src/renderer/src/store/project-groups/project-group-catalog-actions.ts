import {
  projectGroupHookTrustHost,
  projectGroupHookTrustKey
} from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { catalogOwnsHost } from './project-group-owner-routing'
import type { AppStoreGet, AppStoreSet } from '../types'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import type { FetchedProjectGroupCatalog } from './project-group-catalog'
import type { HostCatalogFence } from '../host-catalog/host-catalog-fence'
import type { RepoSlice } from '../repos/repo-state'
import { arrayElementsUnchanged } from '../../lib/catalog-reconciliation/catalog-identity'
import {
  claimHostCatalogFence,
  isHostCatalogFenceCurrent,
  loadRuntimeHostCatalogs,
  markProjectCatalogPending,
  withHostCatalogIdentity
} from '../host-catalog/host-catalog-fence'
import {
  fetchProjectGroupCatalogForTarget,
  mergeFetchedProjectGroupCatalog
} from './project-group-catalog'
import { noteLiveProjectGroupCatalogApplied } from '../repos/saved-host-catalog-rows'

export function createProjectGroupCatalogActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'fetchProjectGroups' | 'fetchProjectGroupsForAllHosts'> {
  const applyCatalog = (catalog: FetchedProjectGroupCatalog, fence: HostCatalogFence): void => {
    if (!isHostCatalogFenceCurrent(get, fence)) {
      return
    }
    set((s) => {
      if (!isHostCatalogFenceCurrent(get, fence)) {
        return s
      }
      noteLiveProjectGroupCatalogApplied(get, catalog.hostId)
      const { projectGroups } = mergeFetchedProjectGroupCatalog(catalog, s.projectGroups)
      const validHookOwners = new Set(
        projectGroups.filter((group) => group.parentPath).map(projectGroupHookTrustKey)
      )
      const retiredKeys = Object.keys(s.trustedOrcaHooks).filter((key) => {
        const host = projectGroupHookTrustHost(key)
        return host && catalogOwnsHost(catalog.hostId, host) && !validHookOwners.has(key)
      })
      const projectGroupCatalogByHost =
        fence.target.kind === 'environment'
          ? withHostCatalogIdentity(s.projectGroupCatalogByHost ?? {}, catalog.hostId, fence)
          : s.projectGroupCatalogByHost
      if (arrayElementsUnchanged(projectGroups, s.projectGroups) && retiredKeys.length === 0) {
        return projectGroupCatalogByHost === s.projectGroupCatalogByHost
          ? s
          : { projectGroupCatalogByHost }
      }
      const trustedOrcaHooks = { ...s.trustedOrcaHooks }
      for (const key of retiredKeys) {
        delete trustedOrcaHooks[key]
      }
      return {
        projectGroups,
        projectGroupCatalogByHost,
        trustedOrcaHooks,
        folderWorkspacePathStatuses: {}
      }
    })
  }

  const readCatalog = async (fence: HostCatalogFence) => {
    markProjectCatalogPending(set, get, fence, 'projectGroupCatalogByHost')
    applyCatalog(await fetchProjectGroupCatalogForTarget(fence.target), fence)
  }

  return {
    fetchProjectGroups: async (options) => {
      try {
        const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
        const fence = claimHostCatalogFence(get, 'project-groups', target)
        await readCatalog(fence)
      } catch (err) {
        if (options.throwOnError) {
          throw err
        }
        console.error('Failed to fetch project groups:', err)
      }
    },

    // Why: startup renders an all-host sidebar; replacing groups with only the active host leaves other hosts' repos visible but ungrouped.
    fetchProjectGroupsForAllHosts: async (options) => {
      try {
        const target = { kind: 'local' as const }
        const fence = claimHostCatalogFence(get, 'project-groups', target)
        await readCatalog(fence)
      } catch (err) {
        console.error('Failed to fetch local project groups for all-host load:', err)
      }
      if (options?.remoteHosts === 'skip') {
        return
      }
      await loadRuntimeHostCatalogs(get, 'project-groups', async (target, fence) => {
        try {
          await readCatalog(fence)
        } catch (err) {
          console.warn(
            `Skipped project groups for runtime environment ${target.environmentId}:`,
            err
          )
        }
      })
    }
  }
}
