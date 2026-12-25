import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { retireWorkspaceActivityStamps } from '../slices/worktrees/session/workspace-activity-stamps'
import { continueFolderLaunchDrafts } from '@/components/native-chat/drafts/native-chat-launch-draft-continuity'
import type { AppStoreGet, AppStoreSet } from '../types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { recordHostFoldersFailure, recordHostFoldersLoad } from './host-folder-load-timing'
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
  isHostCatalogIdentityCurrent,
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
import { getFolderWorkspaceUpdateCoordinator } from './folder-workspace-update-coordinator'

function readHostProjectGroups(
  get: AppStoreGet,
  target: RuntimeClientTarget
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  return get()
    .fetchProjectGroups({
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null,
      throwOnError: true
    })
    .then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    )
}

function clearHydratedRestoredOwners(
  set: AppStoreSet,
  get: AppStoreGet,
  hydratedFences: ReadonlyMap<ExecutionHostId, HostCatalogFence>,
  localFence: HostCatalogFence,
  listedRuntimeHostIds: ReadonlySet<ExecutionHostId> | null
): void {
  const hydratedHostIds = new Set(
    [...hydratedFences]
      .filter(([, fence]) => isHostCatalogFenceCurrent(get, fence))
      .map(([hostId]) => hostId)
  )
  set((s) => {
    const next = reuseEqualRecordMap(
      s.restoredRuntimeHostIdByWorkspaceSessionKey,
      clearRestoredFolderWorkspaceSessionOwners(s.restoredRuntimeHostIdByWorkspaceSessionKey, s, {
        hydratedHostIds,
        // A newer load re-claims the local fence; this load's env list is stale then.
        listedRuntimeHostIds: isHostCatalogFenceCurrent(get, localFence)
          ? listedRuntimeHostIds
          : null
      })
    )
    return next === s.restoredRuntimeHostIdByWorkspaceSessionKey
      ? s
      : { restoredRuntimeHostIdByWorkspaceSessionKey: next }
  })
}

export function createFolderWorkspaceCatalogActions(
  set: AppStoreSet,
  get: AppStoreGet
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

  // Reads per host catalog. A read a newer one fenced out waits for newer rows to land, so its
  // caller (a just-created bot's home opening) never sees a store older than its own read.
  type HostReads = {
    out: number
    newest: number
    landed: number
    waiters: ((landed: boolean) => void)[]
  }
  const readsByHost = new Map<string, HostReads>()
  const readCatalog = async (
    target: RuntimeClientTarget,
    fence: HostCatalogFence,
    withGroups = false
  ): Promise<{ applied: boolean; groupsSucceeded: boolean; newerLanded?: Promise<boolean> }> => {
    const reads = readsByHost.get(fence.key) ?? { out: 0, newest: 0, landed: 0, waiters: [] }
    readsByHost.set(fence.key, reads)
    reads.out += 1
    reads.newest = Math.max(reads.newest, fence.generation)
    const startedAt = withGroups && target.kind === 'environment' ? performance.now() : null
    const groupsPromise =
      withGroups && target.kind === 'environment' ? readHostProjectGroups(get, target) : null
    let groupsOutcome: { ok: true } | { ok: false; error: unknown } = { ok: true }
    let applied = false
    let folderError: unknown
    let hasFolderError = false
    try {
      if (withGroups && target.kind === 'local') {
        groupsOutcome = await readHostProjectGroups(get, target)
      }
      const catalog = await fetchFolderWorkspaceCatalogForTarget(target, get().projectGroups)
      if (groupsPromise) {
        groupsOutcome = await groupsPromise
      }
      applied = applyCatalog(catalog, fence)
    } catch (err) {
      hasFolderError = true
      folderError = err
    } finally {
      reads.out -= 1
      if (applied) {
        reads.landed = fence.generation
      }
      if (applied || reads.out === 0) {
        for (const settle of reads.waiters.splice(0)) {
          settle(applied)
        }
      }
    }
    if (hasFolderError) {
      if (groupsPromise) {
        await groupsPromise
      }
      if (startedAt !== null && isHostCatalogIdentityCurrent(get(), fence)) {
        recordHostFoldersFailure(folderError)
      }
      throw folderError
    }
    if (startedAt !== null && applied) {
      if (groupsOutcome.ok) {
        recordHostFoldersLoad(performance.now() - startedAt)
      } else {
        recordHostFoldersFailure(groupsOutcome.error)
      }
    }
    // Dropped for another reason than a newer read (the host changed): as before, nothing to wait for.
    if (applied || reads.landed > fence.generation || reads.newest === fence.generation) {
      return { applied, groupsSucceeded: groupsOutcome.ok }
    }
    return {
      applied,
      groupsSucceeded: groupsOutcome.ok,
      newerLanded:
        reads.out > 0
          ? new Promise((resolve) => reads.waiters.push(resolve))
          : Promise.resolve(false)
    }
  }

  return {
    fetchFolderWorkspaces: async (options) => {
      try {
        const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
        const fence = claimHostCatalogFence(get, 'folder-workspaces', target)
        const { newerLanded } = await readCatalog(target, fence, options.withGroups === true)
        // A host that went away mid-read drops every read quietly; its reconnect reads again.
        if (newerLanded && !(await newerLanded) && isHostCatalogIdentityCurrent(get(), fence)) {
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
      const withGroups = options?.withGroups === true
      const hydratedFolderWorkspaceFences = new Map<ExecutionHostId, HostCatalogFence>()
      let listedRuntimeHostIds: ReadonlySet<ExecutionHostId> | null = null
      const localTarget = { kind: 'local' as const }
      const localFence = claimHostCatalogFence(get, 'folder-workspaces', localTarget)
      const clearRestoredOwnersForHydratedHosts = (): void =>
        clearHydratedRestoredOwners(
          set,
          get,
          hydratedFolderWorkspaceFences,
          localFence,
          listedRuntimeHostIds
        )
      const loadLocal = async (): Promise<void> => {
        try {
          const result = await readCatalog(localTarget, localFence, withGroups)
          if (result.applied && result.groupsSucceeded) {
            hydratedFolderWorkspaceFences.set(getRuntimeTargetHostId(localTarget), localFence)
          }
        } catch (err) {
          console.error('Failed to fetch local folder workspaces for all-host load:', err)
        }
      }
      const localLoad = loadLocal()
      if (options?.remoteHosts === 'skip') {
        await localLoad
        clearRestoredOwnersForHydratedHosts()
        return
      }

      await loadRuntimeHostCatalogs(
        get,
        'folder-workspaces',
        async (target, fence) => {
          try {
            const result = await readCatalog(target, fence, withGroups)
            if (result.applied && result.groupsSucceeded) {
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
      await localLoad
      clearRestoredOwnersForHydratedHosts()
    }
  }
}
