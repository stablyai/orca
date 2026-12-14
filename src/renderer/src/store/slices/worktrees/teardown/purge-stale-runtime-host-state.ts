import { beginEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import type { WorktreePurgeTarget } from './worktree-purge-target'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  dropRuntimeHostedCatalogRows,
  isRemovedRuntimeEnvironmentId,
  isRemovedRuntimeHostId
} from '../../../host-catalog/removed-runtime-host-rows'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import { pruneRemovedRuntimeHostMetadata } from './removed-runtime-host-metadata'
import {
  dropEmptyRowsOfRetiredRepos,
  pruneRemovedRuntimeHostCaches,
  retiredRepoIdsOf
} from './removed-runtime-host-caches'
import { dropWorktreeRowsForRemovedRuntimeEnvironments } from './stale-runtime-worktree-rows'
import { retireRemovedHostStamps } from './worktree-purge-state'
import { purgeRemovedRuntimeTargets } from './removed-runtime-host-surface-purge'
import { workspaceSurvivingHosts } from './host-twin-purge-scopes'
import { removeWorktreeVisitEntriesForTargets } from '@/lib/workspace/activation/worktree-visit-recency'
import { settleAttentionRemovedBy } from '../../workspace-attention/attention-removal-follow-up'
import { flushRetiredHostEdits } from './removed-workspace-unsaved-files'

export function createPurgeStaleRuntimeHostState(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['purgeStaleRuntimeHostState'] {
  const purge: WorktreeSlice['purgeStaleRuntimeHostState'] = (removedEnvironmentIds) => {
    const removed = new Set(removedEnvironmentIds)
    if (removed.size === 0) {
      return
    }
    // Why before the purge: delayed views must commit text it may offer back.
    flushRetiredHostEdits(get(), removed)
    // Why no flag settle: the purged host's rows are dropped here, and a surviving same-id row on
    // another host must keep its own flag (a marker-less Mark as unread included).
    settleAttentionRemovedBy(
      set,
      get,
      () =>
        get().updateAgentStatusState((s, changedPaneKeys) => {
          const repoIdsWithRemovedOwners = new Set<string>()
          const survivingRepoIds = new Set<string>()
          const repoIdsWithSurvivingOwners = new Set<string>()
          const survivingRepos: Repo[] = []
          for (const repo of s.repos) {
            if (isRemovedRuntimeHostId(getRepoExecutionHostId(repo), removed)) {
              repoIdsWithRemovedOwners.add(repo.id)
            } else {
              survivingRepos.push(repo)
              survivingRepoIds.add(repo.id)
              repoIdsWithSurvivingOwners.add(repo.id)
            }
          }
          const reposChanged = survivingRepos.length !== s.repos.length

          // Why: a repoId-less setup on the removed host can still split a surviving project group, so drop every setup it owns.
          const survivingSetups: ProjectHostSetup[] = []
          for (const setup of s.projectHostSetups) {
            if (isRemovedRuntimeHostId(setup.hostId, removed)) {
              if (setup.repoId) {
                repoIdsWithRemovedOwners.add(setup.repoId)
              }
            } else {
              survivingSetups.push(setup)
              if (setup.repoId) {
                repoIdsWithSurvivingOwners.add(setup.repoId)
              }
            }
          }
          const setupsChanged = survivingSetups.length !== s.projectHostSetups.length
          const projectGroups = dropRuntimeHostedCatalogRows(s.projectGroups, removed)
          const folderWorkspaces = dropRuntimeHostedCatalogRows(s.folderWorkspaces, removed)
          const groupsChanged =
            projectGroups !== s.projectGroups || folderWorkspaces !== s.folderWorkspaces
          const detectedRows: Record<string, DetectedWorktreeListResult['worktrees']> =
            Object.fromEntries(
              Object.entries(s.detectedWorktreesByRepo).map(([repoId, result]) => [
                repoId,
                result.worktrees
              ])
            )
          // Why: repo/setup catalogs can lag session hydration, so hosted worktree rows are ownership evidence during that gap.
          const recordWorktreeOwners = (
            rowsByRepo: Record<
              string,
              readonly { hostId?: ExecutionHostId; runtimeOwnerEnvironmentId?: string }[]
            >
          ): void => {
            for (const [repoId, rows] of Object.entries(rowsByRepo)) {
              for (const row of rows) {
                if (!row.hostId && !row.runtimeOwnerEnvironmentId) {
                  continue
                }
                const ownerWasRemoved = row.runtimeOwnerEnvironmentId
                  ? isRemovedRuntimeEnvironmentId(row.runtimeOwnerEnvironmentId, removed)
                  : isRemovedRuntimeHostId(row.hostId, removed)
                const ownerSet = ownerWasRemoved
                  ? repoIdsWithRemovedOwners
                  : repoIdsWithSurvivingOwners
                ownerSet.add(repoId)
              }
            }
          }
          recordWorktreeOwners(s.worktreesByRepo)
          recordWorktreeOwners(detectedRows)

          const removedWorktreeTargets: WorktreePurgeTarget[] = []
          const seenRemovedWorktreeTargets = new Set<string>()
          const addRemovedWorktreeTarget = (
            worktreeId: string,
            hostId: ExecutionHostId | undefined
          ): void => {
            const identity = `${hostId ?? ''}\u0000${worktreeId}`
            if (seenRemovedWorktreeTargets.has(identity)) {
              return
            }
            seenRemovedWorktreeTargets.add(identity)
            removedWorktreeTargets.push(hostId ? { id: worktreeId, hostId } : { id: worktreeId })
          }
          for (const folder of selectFolderWorkspaces(s)) {
            if (isRemovedRuntimeHostId(folder.executionHostId, removed)) {
              const hostId = parseExecutionHostId(folder.executionHostId)?.id
              if (hostId) {
                addRemovedWorktreeTarget(folderWorkspaceKey(folder.id), hostId)
              }
            }
          }
          let survivingRestoredSessionOwners = s.restoredRuntimeHostIdByWorkspaceSessionKey
          for (const [workspaceKey, hostId] of Object.entries(
            s.restoredRuntimeHostIdByWorkspaceSessionKey
          )) {
            const scope = parseWorkspaceKey(workspaceKey)
            const targetId = scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
            const isFolder = scope?.type === 'folder'
            if (!isRemovedRuntimeHostId(hostId, removed)) {
              if (!isFolder) {
                // Why: restored sessions can be the only surviving-owner evidence before catalogs load.
                repoIdsWithSurvivingOwners.add(getRepoIdFromWorktreeId(targetId))
              }
              continue
            }
            // Restored session ownership is authoritative even before catalog rows hydrate.
            addRemovedWorktreeTarget(targetId, hostId)
            if (!isFolder) {
              repoIdsWithRemovedOwners.add(getRepoIdFromWorktreeId(targetId))
            }
            if (survivingRestoredSessionOwners === s.restoredRuntimeHostIdByWorkspaceSessionKey) {
              survivingRestoredSessionOwners = { ...survivingRestoredSessionOwners }
            }
            delete survivingRestoredSessionOwners[workspaceKey]
          }

          // Why: a survivor whose folder row has not hydrated would otherwise save its kept surfaces into the local partition.
          const removedHostIds = new Set([...removed].map(toRuntimeExecutionHostId))
          for (const { id, hostId } of removedWorktreeTargets) {
            if (
              !hostId ||
              parseWorkspaceKey(id)?.type !== 'folder' ||
              survivingRestoredSessionOwners[id] ||
              folderWorkspaces.some((folder) => folderWorkspaceKey(folder.id) === id)
            ) {
              continue
            }
            // A removed machine's relayed WSL host went with it, so it is no survivor either.
            const survivors = workspaceSurvivingHosts(s, id, removedHostIds).filter(
              (hostId) => !isRemovedRuntimeHostId(hostId, removed)
            )
            if (survivors.length === 1 && parseExecutionHostId(survivors[0])?.kind === 'runtime') {
              survivingRestoredSessionOwners = {
                ...survivingRestoredSessionOwners,
                [id]: survivors[0]
              }
            }
          }

          // Why: legacy rows predate host stamps; every owner record must agree no host survives before an unhosted row is retired.
          const repoIdsWithoutSurvivingOwners = new Set(repoIdsWithRemovedOwners)
          for (const repoId of repoIdsWithSurvivingOwners) {
            repoIdsWithoutSurvivingOwners.delete(repoId)
          }

          const worktreeDrop = dropWorktreeRowsForRemovedRuntimeEnvironments(
            s.worktreesByRepo,
            removed,
            repoIdsWithoutSurvivingOwners
          )
          const detectedDrop = dropWorktreeRowsForRemovedRuntimeEnvironments(
            detectedRows,
            removed,
            repoIdsWithoutSurvivingOwners
          )

          // A repo that left `repos` with no owner left keeps no empty row list behind.
          const retired = retiredRepoIdsOf(s.repos, repoIdsWithoutSurvivingOwners)
          const worktreeRows = dropEmptyRowsOfRetiredRepos(worktreeDrop.rowsByRepo, retired)
          const detectedWorktreeRows = dropEmptyRowsOfRetiredRepos(detectedDrop.rowsByRepo, retired)
          const worktreesChanged = worktreeRows !== s.worktreesByRepo
          const detectedChanged = detectedWorktreeRows !== detectedRows

          const removedRows = [...worktreeDrop.removedRows, ...detectedDrop.removedRows]
          for (const row of removedRows) {
            const runtimeHostId =
              row.runtimeOwnerEnvironmentId &&
              isRemovedRuntimeEnvironmentId(row.runtimeOwnerEnvironmentId, removed)
                ? toRuntimeExecutionHostId(row.runtimeOwnerEnvironmentId)
                : undefined
            addRemovedWorktreeTarget(row.id, runtimeHostId ?? row.hostId)
          }
          // Why: terminal tabs hydrate before worktree metadata, so session-only ids for owner-less repos still need purging.
          if (repoIdsWithoutSurvivingOwners.size > 0) {
            for (const worktreeId of Object.keys(s.tabsByWorktree)) {
              const scope = parseWorkspaceKey(worktreeId)
              const rawWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
              if (
                scope?.type !== 'folder' &&
                repoIdsWithoutSurvivingOwners.has(getRepoIdFromWorktreeId(rawWorktreeId))
              ) {
                addRemovedWorktreeTarget(rawWorktreeId, undefined)
              }
            }
          }
          const targetPurge = purgeRemovedRuntimeTargets(
            s,
            removedWorktreeTargets,
            removed,
            changedPaneKeys
          )
          let purgeState = targetPurge.patch
          const currentLastVisited =
            purgeState.lastVisitedAtByWorktreeId ?? s.lastVisitedAtByWorktreeId
          const nextLastVisitedAtByWorktreeId = removeWorktreeVisitEntriesForTargets(
            currentLastVisited,
            removedWorktreeTargets
          )
          if (nextLastVisitedAtByWorktreeId !== currentLastVisited) {
            purgeState = { ...purgeState, lastVisitedAtByWorktreeId: nextLastVisitedAtByWorktreeId }
          }

          const restoredSessionOwnersChanged =
            survivingRestoredSessionOwners !== s.restoredRuntimeHostIdByWorkspaceSessionKey
          const hostMetadataPatch = pruneRemovedRuntimeHostMetadata(
            { ...s, ...purgeState },
            removed
          )
          const hostCachePatch = pruneRemovedRuntimeHostCaches(s, removed)
          if (
            !hostCachePatch &&
            !reposChanged &&
            !setupsChanged &&
            !groupsChanged &&
            !worktreesChanged &&
            !detectedChanged &&
            !restoredSessionOwnersChanged &&
            !hostMetadataPatch &&
            !targetPurge.changed
          ) {
            return s
          }

          const detectedWorktreesByRepo = detectedChanged
            ? Object.fromEntries(
                Object.entries(s.detectedWorktreesByRepo).flatMap(([repoId, result]) =>
                  detectedWorktreeRows[repoId]
                    ? [[repoId, { ...result, worktrees: detectedWorktreeRows[repoId] }]]
                    : []
                )
              )
            : s.detectedWorktreesByRepo

          return {
            ...purgeState,
            ...retireRemovedHostStamps(
              { ...s, ...purgeState },
              removedWorktreeTargets,
              folderWorkspaces
            ),
            ...hostMetadataPatch,
            ...hostCachePatch,
            ...(reposChanged ? { repos: survivingRepos } : {}),
            ...(setupsChanged ? { projectHostSetups: survivingSetups } : {}),
            ...(groupsChanged ? { projectGroups, folderWorkspaces } : {}),
            ...(worktreesChanged ? { worktreesByRepo: worktreeRows } : {}),
            ...(detectedChanged ? { detectedWorktreesByRepo } : {}),
            ...(restoredSessionOwnersChanged
              ? { restoredRuntimeHostIdByWorkspaceSessionKey: survivingRestoredSessionOwners }
              : {}),
            ...(worktreesChanged || detectedChanged ? { sortEpoch: s.sortEpoch + 1 } : {}),
            // Why: mirror validateRepoScopedUi so a filtered/active sidebar can't reference a purged repo id.
            ...(reposChanged
              ? {
                  activeRepoId:
                    s.activeRepoId && survivingRepoIds.has(s.activeRepoId) ? s.activeRepoId : null,
                  filterRepoIds: s.filterRepoIds.filter((repoId) => survivingRepoIds.has(repoId))
                }
              : {})
          }
        }),
      { settleFlags: false }
    )
  }
  return (ids) => {
    const removed = [...ids]
    const finishRemovals = removed.map((id) =>
      beginEnclosingWorktreeRemoval({ hostId: toRuntimeExecutionHostId(id) })
    )
    try {
      purge(removed)
    } finally {
      finishRemovals.forEach((finish) => finish())
    }
  }
}
