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
  isHostCatalogIdentityCurrent,
  loadRuntimeHostCatalogs,
  withHostCatalogIdentity
} from '../host-catalog/host-catalog-fence'
import {
  type FetchedFolderWorkspaceCatalog,
  clearRestoredFolderWorkspaceSessionOwners,
  createFolderWorkspaceHostResolver,
  fetchFolderWorkspaceCatalogForTarget,
  getFolderWorkspaceCatalogReplacementIdentities,
  mergeFetchedFolderWorkspaceCatalog
} from './folder-workspace-catalog'
import { reuseEqualRecordMap } from '../../lib/catalog-reconciliation/catalog-record-reconciliation'
import { getFolderWorkspaceUpdateCoordinator } from './folder-workspace-mutations'
import { keepFencedFolderNotes } from '../slices/diff-comments/folder-note-fence'
import {
  afterFolderCatalogObserved,
  observeFolderCatalogInput
} from '../slices/diff-comments/folder-note-reconcile'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'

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
    let observedNoteCopies: ReturnType<typeof observeFolderCatalogInput>['observed'] = []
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
      const rowHostId = createFolderWorkspaceHostResolver(current.projectGroups)
      // Why: a protected note copy counts every accepted fetch of its row, even an equal-valued one,
      // and its unsaved and confirmed notes are applied in this same commit.
      const observation = observeFolderCatalogInput({
        catalogHostId: catalog.hostId,
        fetchGeneration: fence.generation,
        merged: folderWorkspaces,
        rowHostId
      })
      observedNoteCopies = observation.observed
      // Why: a fetch sampled before a protected note commit must not roll those notes back.
      const fencedFolderWorkspaces = keepFencedFolderNotes({
        catalogHostId: catalog.hostId,
        fetchGeneration: fence.generation,
        merged: observation.merged,
        current: selectFolderWorkspaces(current),
        rowHostId
      })
      const folderWorkspaceCatalogByHost = withHostCatalogIdentity(
        current.folderWorkspaceCatalogByHost,
        catalog.hostId,
        fence
      )
      const catalogPatch =
        folderWorkspaceCatalogByHost === current.folderWorkspaceCatalogByHost
          ? null
          : { folderWorkspaceCatalogByHost }
      const workspacePatch = arrayElementsUnchanged(
        fencedFolderWorkspaces,
        current.folderWorkspaces
      )
        ? null
        : {
            folderWorkspaces: fencedFolderWorkspaces,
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
    afterFolderCatalogObserved(observedNoteCopies, get, set)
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
    fence: HostCatalogFence
  ): Promise<{ applied: boolean; newerLanded?: Promise<boolean> }> => {
    const reads = readsByHost.get(fence.key) ?? { out: 0, newest: 0, landed: 0, waiters: [] }
    readsByHost.set(fence.key, reads)
    reads.out += 1
    reads.newest = Math.max(reads.newest, fence.generation)
    let applied = false
    try {
      applied = applyCatalog(
        await fetchFolderWorkspaceCatalogForTarget(target, get().projectGroups),
        fence
      )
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
    // Dropped for another reason than a newer read (the host changed): as before, nothing to wait for.
    if (applied || reads.landed > fence.generation || reads.newest === fence.generation) {
      return { applied }
    }
    return {
      applied,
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
        const { newerLanded } = await readCatalog(target, fence)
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
