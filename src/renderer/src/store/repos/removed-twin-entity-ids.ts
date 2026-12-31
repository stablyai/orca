import type { AppState } from '../types'
import type { WorktreePurgeTarget } from '../slices/worktrees/teardown/purge/worktree-purge-target'
import { collectHostTwinPurgeScopes } from '../slices/worktrees/teardown/purge/host-twin-purge-scopes'
import { collectRemovedHostTwinState } from './repo-removal-host-twin-attribution'

/** Workspace id -> the terminal tabs and conversations a removal closes there; an id not listed loses all of them. */
export type RemovedTwinEntityIds = Readonly<Record<string, readonly string[]>>

/** Another host keeping the same workspace id keeps its tabs, as in `removeProject`. */
export function removedTwinEntityIds(
  state: AppState,
  targets: readonly WorktreePurgeTarget[]
): RemovedTwinEntityIds {
  const byWorkspace: Record<string, string[]> = {}
  for (const [hostId, twins] of collectHostTwinPurgeScopes(state, targets)) {
    for (const id of twins.keys()) {
      const removed = collectRemovedHostTwinState(state, new Set([id]), hostId, twins)
      ;(byWorkspace[id] ??= []).push(...removed.terminalTabIds, ...removed.conversationIds)
    }
  }
  return byWorkspace
}
