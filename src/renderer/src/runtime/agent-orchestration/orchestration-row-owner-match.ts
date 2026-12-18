import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { StructuredTab } from '@/components/native-chat/session/status/structured-agent-session-tabs'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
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

export type RowIdentities = {
  aliases: Map<string, string>
  canonical: Map<string, { key: string; host: string | null }>
  worktrees: Map<string, string>
}

export type RowEntry = {
  tabId: string
  sessionId: string
  worktreeId: string
  actual: string
  key: string
  host: string | null
  unstamped: boolean
}

export type TabsByWorktree = Record<string, Tab[]>

/** Live chat rows by workspace, so a one-workspace tab write re-reads only that workspace. */
export type RowLedger = {
  source: TabsByWorktree
  structuredTabs: readonly StructuredTab[]
  ownerInputs: unknown[]
  ownerState: WorktreeRuntimeOwnerState
  unstampedWorktrees: Set<string>
  byWorkspace: Map<string, RowEntry[]>
  actualCounts: Map<string, number>
  aliasCounts: Map<string, number>
  rows: RowIdentities
}

export type RowOwnerChange =
  | { kind: 'same' }
  | { kind: 'active-only'; worktreeIds: string[] }
  | { kind: 'changed' }

function sameOwnerCatalog(
  previous: WorktreeRuntimeOwnerState,
  next: WorktreeRuntimeOwnerState
): boolean {
  if (
    selectFolderWorkspaces(previous) !== selectFolderWorkspaces(next) ||
    previous.projectGroups !== next.projectGroups ||
    previous.runtimeEnvironments !== next.runtimeEnvironments ||
    previous.runtimeEnvironmentCatalogHydrated !== next.runtimeEnvironmentCatalogHydrated ||
    previous.settings !== next.settings ||
    previous.restoredRuntimeHostIdByWorkspaceSessionKey !==
      next.restoredRuntimeHostIdByWorkspaceSessionKey ||
    previous.removedRuntimeEnvironmentIds !== next.removedRuntimeEnvironmentIds
  ) {
    return false
  }
  if (
    previous.repos !== next.repos &&
    (!previous.repos || !next.repos || !sameRepoSessionOwnership(previous.repos, next.repos))
  ) {
    return false
  }
  return (
    sameWorktreeOwnershipBuckets(selectWorktreesByRepo(previous), selectWorktreesByRepo(next)) &&
    sameDetectedWorktreeOwnershipBuckets(
      selectDetectedWorktreesByRepo(previous),
      selectDetectedWorktreesByRepo(next)
    )
  )
}

/** Classifies whether owner-input changes can affect any unstamped structured chat tab. */
export function classifyRowOwnerChange(
  previousInputs: readonly unknown[],
  previousState: WorktreeRuntimeOwnerState,
  nextInputs: readonly unknown[],
  nextState: WorktreeRuntimeOwnerState,
  unstampedWorktrees: ReadonlySet<string>
): RowOwnerChange {
  if (
    nextInputs.every((value, index) => value === previousInputs[index]) ||
    unstampedWorktrees.size === 0
  ) {
    return { kind: 'same' }
  }
  if (!sameOwnerCatalog(previousState, nextState)) {
    return { kind: 'changed' }
  }
  if (
    previousState.activeWorktreeId === nextState.activeWorktreeId &&
    previousState.activeWorkspaceExecutionHostId === nextState.activeWorkspaceExecutionHostId
  ) {
    return { kind: 'same' }
  }
  const worktreeIds: string[] = []
  if (previousState.activeWorktreeId && unstampedWorktrees.has(previousState.activeWorktreeId)) {
    worktreeIds.push(previousState.activeWorktreeId)
  }
  if (
    nextState.activeWorktreeId &&
    nextState.activeWorktreeId !== previousState.activeWorktreeId &&
    unstampedWorktrees.has(nextState.activeWorktreeId)
  ) {
    worktreeIds.push(nextState.activeWorktreeId)
  }
  return worktreeIds.length === 0 ? { kind: 'same' } : { kind: 'active-only', worktreeIds }
}
