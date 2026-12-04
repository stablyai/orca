import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { retireWorkspaceActivityStamps } from '../slices/worktrees/session/workspace-activity-stamps'
import { continueFolderLaunchDrafts } from '@/components/native-chat/drafts/native-chat-launch-draft-continuity'
import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRuntimeTargetHostId,
  runtimeTargetForOwnerEnvironment
} from '../../runtime/rpc/targets/runtime-client-target'

import type { RepoSlice } from '../repos/repo-state'
import { arrayElementsUnchanged } from '../../lib/catalog-reconciliation/catalog-identity'
import {
  type HostCatalogFence,
  claimHostCatalogFence,
  isHostCatalogFenceCurrent,
  loadRuntimeHostCatalogs,
  withHostCatalogIdentity
} from '../host-catalog/host-catalog-fence'
import {
  type FetchedFolderWorkspaceCatalog,
  clearRestoredFolderWorkspaceSessionOwners,
  fetchFolderWorkspaceCatalogForTarget,
  getFolderWorkspaceCatalogReplacementIdentities,
  mergeFetchedFolderWorkspaceCatalog
} from './folder-workspace-catalog'
import { reuseEqualRecordMap } from '../../lib/catalog-reconciliation/catalog-record-reconciliation'
import { getFolderWorkspaceUpdateCoordinator } from './folder-workspace-mutations'

export function createFolderWorkspaceCatalogActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<RepoSlice, 'fetchFolderWorkspaces' | 'fetchFolderWorkspacesForAllHosts'> {
  // Why: folder workspaces are owned through their project groups; merge each host's folder slice against them.
  const applyCatalog = (
    catalog: FetchedFolderWorkspaceCatalog,
    fence: HostCatalogFence
  ): boolean => {
    if (!isHostCatalogFenceCurrent(get, fence)) {
      return false
    }
    let applied = false
    set((current) => {
      if (!isHostCatalogFenceCurrent(get, fence)) {
        return current
      }
      applied = true
      continueFolderLaunchDrafts(catalog)
      getFolderWorkspaceUpdateCoordinator(get).recordCatalogReplacement(
        getFolderWorkspaceCatalogReplacementIdentities(
          catalog,
          current.folderWorkspaces,
          current.projectGroups
        )
      )
      const { folderWorkspaces, removedFolderWorkspaces } = mergeFetchedFolderWorkspaceCatalog(
        catalog,
        current.folderWorkspaces,
        current.projectGroups
      )
      const folderWorkspaceCatalogByHost = withHostCatalogIdentity(
        current.folderWorkspaceCatalogByHost,
        catalog.hostId,
        fence
      )
      const catalogPatch =
        folderWorkspaceCatalogByHost === current.folderWorkspaceCatalogByHost
          ? null
          : { folderWorkspaceCatalogByHost }
      const workspacePatch = arrayElementsUnchanged(folderWorkspaces, current.folderWorkspaces)
        ? null
        : {
            folderWorkspaces,
            folderWorkspacePathStatuses: {},
            ...retireWorkspaceActivityStamps(
              current,
              removedFolderWorkspaces.map((folder) => ({
                identity: getFolderWorkspaceHostIdentity(folder)
              }))
            )
          }
      return catalogPatch || workspacePatch ? { ...catalogPatch, ...workspacePatch } : current
    })
    return applied
  }

  // Reads out per host catalog. A read a newer one fenced out can wait for the next rows to land,
  // so its caller (a just-created bot's home opening) never sees a store older than its own read.
  const readsOut = new Map<string, { count: number; waiters: ((landed: boolean) => void)[] }>()
  const readCatalog = async (
    target: RuntimeClientTarget,
    fence: HostCatalogFence
  ): Promise<{ applied: boolean; newerLanded?: Promise<boolean> }> => {
    const reads = readsOut.get(fence.key) ?? { count: 0, waiters: [] }
    readsOut.set(fence.key, reads)
    reads.count += 1
    let applied = false
    try {
      applied = applyCatalog(
        await fetchFolderWorkspaceCatalogForTarget(target, get().projectGroups),
        fence
      )
    } finally {
      reads.count -= 1
      if (applied || reads.count === 0) {
        for (const settle of reads.waiters.splice(0)) {
          settle(applied)
        }
      }
      if (reads.count === 0) {
        readsOut.delete(fence.key)
      }
    }
    if (applied || reads.count === 0) {
      return { applied }
    }
    return { applied, newerLanded: new Promise((resolve) => reads.waiters.push(resolve)) }
  }

  return {
    fetchFolderWorkspaces: async (options) => {
      try {
        const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
        const fence = claimHostCatalogFence(get, 'folder-workspaces', target)
        const { newerLanded } = await readCatalog(target, fence)
        if (newerLanded && !(await newerLanded)) {
          throw new Error('The folder workspace read that replaced this one did not land.')
        }
      } catch (err) {
        console.error('Failed to fetch folder workspaces:', err)
        if (options.throwOnError) {
          throw err
        }
      }
    },

    fetchFolderWorkspacesForAllHosts: async (options) => {
      const hydratedFolderWorkspaceFences = new Map<ExecutionHostId, HostCatalogFence>()
      let listedRuntimeHostIds: ReadonlySet<ExecutionHostId> | null = null
      const localTarget = { kind: 'local' as const }
      const localFence = claimHostCatalogFence(get, 'folder-workspaces', localTarget)
      const clearRestoredOwnersForHydratedHosts = (): void => {
        const hydratedFolderWorkspaceHostIds = new Set(
          [...hydratedFolderWorkspaceFences]
            .filter(([, fence]) => isHostCatalogFenceCurrent(get, fence))
            .map(([hostId]) => hostId)
        )
        set((s) => {
          const restoredRuntimeHostIdByWorkspaceSessionKey = reuseEqualRecordMap(
            s.restoredRuntimeHostIdByWorkspaceSessionKey,
            clearRestoredFolderWorkspaceSessionOwners(
              s.restoredRuntimeHostIdByWorkspaceSessionKey,
              s,
              {
                hydratedHostIds: hydratedFolderWorkspaceHostIds,
                // A newer load re-claims the local fence; this load's env list is stale then.
                listedRuntimeHostIds: isHostCatalogFenceCurrent(get, localFence)
                  ? listedRuntimeHostIds
                  : null
              }
            )
          )
          return restoredRuntimeHostIdByWorkspaceSessionKey ===
            s.restoredRuntimeHostIdByWorkspaceSessionKey
            ? s
            : { restoredRuntimeHostIdByWorkspaceSessionKey }
        })
      }
      try {
        if ((await readCatalog(localTarget, localFence)).applied) {
          hydratedFolderWorkspaceFences.set(getRuntimeTargetHostId(localTarget), localFence)
        }
      } catch (err) {
        console.error('Failed to fetch local folder workspaces for all-host load:', err)
      }
      if (options?.remoteHosts === 'skip') {
        clearRestoredOwnersForHydratedHosts()
        return
      }

      await loadRuntimeHostCatalogs(
        get,
        'folder-workspaces',
        async (target, fence) => {
          try {
            if ((await readCatalog(target, fence)).applied) {
              hydratedFolderWorkspaceFences.set(getRuntimeTargetHostId(target), fence)
            }
          } catch (err) {
            console.warn(
              `Skipped folder workspaces for runtime environment ${target.environmentId}:`,
              err
            )
          }
        },
        undefined,
        (environmentIds) => {
          listedRuntimeHostIds = new Set(environmentIds.map(toRuntimeExecutionHostId))
        }
      )
      clearRestoredOwnersForHydratedHosts()
    }
  }
}
