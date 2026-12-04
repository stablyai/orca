import type { WorktreeRuntimeOwnerState } from '../../lib/workspace/ownership/worktree-runtime-owner-state'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../store/workspaces/catalog/workspace-record-fields'
import { isKnownStructuredSessionWorktree } from '../native-chat/local-sessions/local-structured-session-tab-retirement'
import type { WebSessionTabsSyncState } from '../web-session-tabs-sync/state'
import { createSessionTabsAuthorityRepairLane } from '../web-session-tabs-sync/tracking/session-tabs-authority-repair'
import {
  isCurrentLocalStructuredSessionGeneration,
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionGeneration,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'

/** The local structured-session mirror's lane, keyed by worktree. */
const localRepairLane = createSessionTabsAuthorityRepairLane({
  logLabel: 'structured-session-tabs',
  generation: localStructuredSessionGeneration,
  isCurrent: isCurrentLocalStructuredSessionGeneration,
  isStillRetired: (worktreeId, publicationEpoch) =>
    localStructuredSessionEpochHistoryByWorktree
      .get(worktreeId)
      ?.retired.includes(publicationEpoch) ?? false
})

export const scheduleRetiredEpochRepair = localRepairLane.schedule
export function forgetRetiredEpochRepairsOutside(isKnown: (worktreeId: string) => boolean): void {
  localRepairLane.forget((worktreeId) => !isKnown(worktreeId))
}

let sweptMembership: readonly unknown[] = []

// Deleted worktrees must release publisher cursors instead of retaining them for renderer lifetime.
// Sweep only when membership or the registries changed: unchanged ones leave nothing to release.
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
