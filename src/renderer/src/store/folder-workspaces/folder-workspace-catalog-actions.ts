import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { retireWorkspaceActivityStamps } from '../slices/worktrees/session/workspace-activity-stamps'
import { continueFolderLaunchDrafts } from '@/store/native-chat/drafts/native-chat-launch-draft-continuity'
import type { AppStoreGet, AppStoreSet } from '../types'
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
  fetchFolderWorkspaceCatalogForTarget,
  getFolderWorkspaceCatalogReplacementIdentities,
  qualifyPairedFolders,
  mergeFetchedFolderWorkspaceCatalog
} from './folder-workspace-catalog'
import { reuseEqualRecordMap } from '../../lib/catalog-reconciliation/catalog-record-reconciliation'
import { getFolderWorkspaceUpdateCoordinator } from './folder-workspace-update-coordinator'
import { beginHostFoldersLoad } from './host-folder-load-timing'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'

type GroupsReadOutcome = { ok: true } | { ok: false; error: unknown }

function readHostProjectGroups(
  get: AppStoreGet,
  target: RuntimeClientTarget
): Promise<GroupsReadOutcome> {
  return get()
    .fetchProjectGroups({
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null,
      throwOnError: true
    })
    .then(
      () => ({ ok: true as const }),
      (err) => {
        if (target.kind === 'environment') {
          console.warn(
            `Skipped project groups for runtime environment ${target.environmentId}:`,
            err
          )
        } else {
          console.error('Failed to fetch local project groups for all-host load:', err)
        }
        return { ok: false as const, error: err }
      }
    )
}

function clearHydratedRestoredOwners(
  set: AppStoreSet,
  get: AppStoreGet,
  hydratedFences: ReadonlyMap<ExecutionHostId, HostCatalogFence>,
  isHydratedCurrent: (fence: HostCatalogFence) => boolean,
  localFence: HostCatalogFence,
  listedRuntimeHostIds: ReadonlySet<ExecutionHostId> | null
): void {
  const hydratedHostIds = new Set(
    [...hydratedFences].filter(([, fence]) => isHydratedCurrent(fence)).map(([hostId]) => hostId)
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

async function publishPairedFolders(
  catalog: FetchedFolderWorkspaceCatalog,
  groups: Promise<GroupsReadOutcome>,
  fence: HostCatalogFence,
  get: AppStoreGet,
  set: AppStoreSet,
  applyCatalog: () => boolean
): Promise<boolean> {
  const { hostId, folderWorkspaces } = catalog
  const current = get()
  // Initial folders can render before their groups. Refreshes and twins need the new owners first.
  if (
    selectFolderWorkspaces(current).some((row) => row.executionHostId === hostId) ||
    current.projectGroups.some((group) => group.executionHostId === hostId) ||
    new Set(folderWorkspaces.map((row) => row.id)).size !== folderWorkspaces.length
  ) {
    await groups
    return applyCatalog()
  }
  const applied = applyCatalog()
  if (applied && (await groups).ok && isHostCatalogFenceCurrent(get, fence)) {
    // Include creations that landed while the groups were loading.
    set((s) => {
      const currentRows = selectFolderWorkspaces(s)
      const rows = qualifyPairedFolders(currentRows, s.projectGroups, hostId)
      return arrayElementsUnchanged(rows, currentRows) ? s : { folderWorkspaces: rows }
    })
  }
  return applied
}

export function createFolderWorkspaceCatalogActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'fetchFolderWorkspaces' | 'fetchFolderWorkspacesForAllHosts'> {
  // Why: folder workspaces are owned through their project groups; merge each host's folder slice against them.
  const applyCatalog = (
    catalog: FetchedFolderWorkspaceCatalog,
    fence: HostCatalogFence,
    atStart: RepoSlice['folderWorkspaces']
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
      const previous = selectFolderWorkspaces(current)
      getFolderWorkspaceUpdateCoordinator(get).recordCatalogReplacement(
        getFolderWorkspaceCatalogReplacementIdentities(catalog, atStart, current.projectGroups)
      )
      const { folderWorkspaces, removedFolderWorkspaces } = mergeFetchedFolderWorkspaceCatalog(
        catalog,
        previous,
        current.projectGroups,
        atStart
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
      const workspacePatch = arrayElementsUnchanged(folderWorkspaces, previous)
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
  const isHydratedFenceCurrent = (fence: HostCatalogFence): boolean => {
    if (isHostCatalogFenceCurrent(get, fence)) {
      return true
    }
    const reads = readsByHost.get(fence.key)
    return (
      isHostCatalogIdentityCurrent(get(), fence) &&
      !!reads &&
      reads.landed > fence.generation &&
      reads.landed === reads.newest
    )
  }
  const readCatalog = async (
    target: RuntimeClientTarget,
    fence: HostCatalogFence,
    groups?: Promise<GroupsReadOutcome> | null
  ): Promise<{ applied: boolean; newerLanded?: Promise<boolean> }> => {
    const reads = readsByHost.get(fence.key) ?? { out: 0, newest: 0, landed: 0, waiters: [] }
    readsByHost.set(fence.key, reads)
    reads.out += 1
    reads.newest = Math.max(reads.newest, fence.generation)
    let applied = false
    try {
      const atStart = selectFolderWorkspaces(get())
      const catalog = await fetchFolderWorkspaceCatalogForTarget(target, get().projectGroups)
      const apply = () => applyCatalog(catalog, fence, atStart)
      applied =
        groups &&
        target.kind === 'environment' &&
        selectFolderWorkspaces(catalog).some((row) => !row.connectionId)
          ? await publishPairedFolders(catalog, groups, fence, get, set, apply)
          : apply()
    } finally {
      reads.out -= 1
      if (applied) {
        reads.landed = Math.max(reads.landed, fence.generation)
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
      const target = runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId)
      const fence = claimHostCatalogFence(get, 'folder-workspaces', target)
      const finish = options.withGroups ? beginHostFoldersLoad(get, fence) : null
      const groups = options.withGroups ? readHostProjectGroups(get, target) : null
      try {
        const { applied, newerLanded } = await readCatalog(target, fence, groups)
        const groupsOutcome = groups ? await groups : { ok: true as const }
        // A host that went away mid-read drops every read quietly; its reconnect reads again.
        if (newerLanded && !(await newerLanded) && isHostCatalogIdentityCurrent(get(), fence)) {
          throw new Error('The folder workspace read that replaced this one did not land.')
        }
        if (
          options.requireAuthoritative &&
          (!groupsOutcome.ok || !isHostCatalogFenceCurrent(get, fence))
        ) {
          throw new Error('Could not confirm the folder workspace catalog')
        }
        if (applied) {
          finish?.(groupsOutcome.ok, groupsOutcome.ok ? undefined : groupsOutcome.error)
        }
      } catch (err) {
        console.error('Failed to fetch folder workspaces:', err)
        await groups
        finish?.(false, err)
        if (options.throwOnError || options.requireAuthoritative) {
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
          isHydratedFenceCurrent,
          localFence,
          listedRuntimeHostIds
        )
      const loadLocal = async (): Promise<void> => {
        try {
          const groupsSucceeded = !withGroups || (await readHostProjectGroups(get, localTarget)).ok
          if ((await readCatalog(localTarget, localFence)).applied && groupsSucceeded) {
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
          const finish = withGroups ? beginHostFoldersLoad(get, fence) : null
          const groups = withGroups ? readHostProjectGroups(get, target) : null
          try {
            const result = await readCatalog(target, fence, groups)
            const foldersLanded = result.applied || isHostCatalogIdentityCurrent(get(), fence)
            const groupsOutcome = foldersLanded && groups ? await groups : { ok: true as const }
            if (foldersLanded && groupsOutcome.ok) {
              hydratedFolderWorkspaceFences.set(getRuntimeTargetHostId(target), fence)
            }
            if (result.applied) {
              finish?.(groupsOutcome.ok, groupsOutcome.ok ? undefined : groupsOutcome.error)
            }
          } catch (err) {
            console.warn(
              `Skipped folder workspaces for runtime environment ${target.environmentId}:`,
              err
            )
            await groups
            finish?.(false, err)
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
