import type {
  SessionTabsPublicationEpochHistory,
  WebSessionTabsSyncState
} from '../web-session-tabs-sync/state'
import type { WorktreeRuntimeOwnerState } from '../../lib/workspace/ownership/worktree-runtime-owner-state'
import {
  isKnownStructuredSessionWorktree,
  type StructuredSessionTabPublicationVersion
} from '../native-chat/local-sessions/local-structured-session-tab-retirement'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../store/workspaces/catalog/workspace-record-fields'
import { forgetRetiredEpochRepairsOutside } from './retired-epoch-repair'

// Track publisher generation, accepted per-worktree publications and one-shot restore. Every async entry rechecks its starting generation so reset fences in-flight responses.
let syncGeneration = 0
let restorePromise: Promise<void> | null = null

export const localStructuredSessionVersionByWorktree = new Map<
  string,
  StructuredSessionTabPublicationVersion
>()
export const localStructuredSessionEpochHistoryByWorktree = new Map<
  string,
  SessionTabsPublicationEpochHistory
>()

export function localStructuredSessionGeneration(): number {
  return syncGeneration
}

export function isCurrentLocalStructuredSessionGeneration(generation: number): boolean {
  return generation === syncGeneration
}

/** Latch the startup restore, releasing it on failure so a retry can re-run it. */
export function latchLocalStructuredSessionRestore(start: () => Promise<void>): Promise<void> {
  restorePromise ??= start().catch((error: unknown) => {
    restorePromise = null
    throw error
  })
  return restorePromise
}

let sweptMembership: readonly unknown[] = []

// Deleted worktrees must release publisher cursors instead of retaining them for renderer lifetime.
export function releaseCursorsOfRemovedWorktrees(
  state: WebSessionTabsSyncState & WorktreeRuntimeOwnerState,
  registriesGrew: boolean
): void {
  const membership = [
    state.unifiedTabsByWorktree,
    selectWorktreesByRepo(state),
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state)
  ]
  if (!registriesGrew && membership.every((input, index) => input === sweptMembership[index])) {
    return
  }
  sweptMembership = membership
  const isKnown = isKnownStructuredSessionWorktree(state)
  for (const worktreeId of localStructuredSessionVersionByWorktree.keys()) {
    if (!isKnown(worktreeId)) {
      localStructuredSessionVersionByWorktree.delete(worktreeId)
      localStructuredSessionEpochHistoryByWorktree.delete(worktreeId)
    }
  }
  forgetRetiredEpochRepairsOutside(isKnown)
}
