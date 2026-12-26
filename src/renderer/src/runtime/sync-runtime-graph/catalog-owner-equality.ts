import type { AppState } from '@/store/types'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  sameDetectedWorktreeOwnershipBuckets,
  sameRepoSessionOwnership,
  sameWorktreeOwnershipBuckets
} from '@/lib/workspace/ownership/worktree-catalog-ownership-equality'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

// Every field workspace owner resolution reads; the check below fails to compile on a new one.
export const DIRECT_OWNER_FIELDS = [
  'folderWorkspaces',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'settings',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
  'wslMovedProjects'
] as const satisfies readonly (keyof AppState)[]

export const OWNER_FIELDS = [
  ...DIRECT_OWNER_FIELDS,
  'repos',
  'worktreesByRepo',
  'detectedWorktreesByRepo'
] as const satisfies readonly (keyof AppState)[]

// Owner rules compare these only with the workspace they resolve, so they dirty just those two.
export const ACTIVE_OWNER_FIELDS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const satisfies readonly (keyof AppState)[]

type UntrackedOwnerField = Exclude<
  keyof WorktreeOperationRouteState | keyof WorktreeRuntimeOwnerState,
  (typeof OWNER_FIELDS)[number] | (typeof ACTIVE_OWNER_FIELDS)[number]
>
const OWNER_FIELDS_COMPLETE: [UntrackedOwnerField] extends [never] ? true : never = true
void OWNER_FIELDS_COMPLETE

export type CatalogOwnerState = Pick<AppState, (typeof OWNER_FIELDS)[number]>

export function snapshotCatalogOwnerState(state: AppState): CatalogOwnerState {
  return {
    folderWorkspaces: selectFolderWorkspaces(state),
    projectGroups: state.projectGroups,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    settings: state.settings,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    wslMovedProjects: state.wslMovedProjects,
    repos: state.repos,
    worktreesByRepo: selectWorktreesByRepo(state),
    detectedWorktreesByRepo: selectDetectedWorktreesByRepo(state)
  }
}

/** True when workspace ownership resolution produces identical answers across `before` and `after`. */
export function sameCatalogOwnership(
  before: CatalogOwnerState,
  after: CatalogOwnerState,
  options?: { includeInstanceId?: boolean }
): boolean {
  if (DIRECT_OWNER_FIELDS.some((field) => before[field] !== after[field])) {
    return false
  }
  return (
    sameRepoSessionOwnership(before.repos, after.repos) &&
    sameWorktreeOwnershipBuckets(
      selectWorktreesByRepo(before),
      selectWorktreesByRepo(after),
      options
    ) &&
    sameDetectedWorktreeOwnershipBuckets(
      selectDetectedWorktreesByRepo(before),
      selectDetectedWorktreesByRepo(after)
    )
  )
}
