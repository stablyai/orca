// The row a `worktree.ps` listing counts a terminal in, for `viewer`: a teammate's own terminals
// in the row of the Home they run in (the runtime's `ptysVisibleTo` gives the terminals).
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { teammateOfPty } from '../../terminal/records/runtime-terminal-state-records'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup,
  runtimeWorktreePsRowKey,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'
import { readWorktreePsRowToken } from './worktree-ps-row-identity'

export function worktreePsView(
  viewer: TabPerson,
  summaries: Parameters<typeof createRuntimeWorktreePsSummaryLookup>[0],
  platformByRepoId: Parameters<typeof buildRuntimeWorktreeSummaryPathIndex>[1]
): RuntimeWorktreePsSummaryLookup {
  const summaryOf = createRuntimeWorktreePsSummaryLookup(summaries, () =>
    buildRuntimeWorktreeSummaryPathIndex(summaries, platformByRepoId)
  )
  const viewersOwn = (worktreeId: string): boolean =>
    viewer !== 'owner' && teammateOfPty({ worktreeId }) === viewer
  return (id, hostId) => summaryOf(viewersOwn(id) ? physicalWorkspaceOf(id) : id, hostId)
}

/** Wraps a `worktree.ps` lookup with copy-on-write so Stage-B passes never mutate cached Stage-A base rows. */
export function createMutableWorktreePsView(
  viewer: TabPerson,
  summaries: Map<string, RuntimeWorktreePsSummary>,
  platformByRepoId: Parameters<typeof buildRuntimeWorktreeSummaryPathIndex>[1]
): RuntimeWorktreePsSummaryLookup {
  const rawGetSummary = worktreePsView(viewer, summaries, platformByRepoId)
  const mutableCopies = new Map<RuntimeWorktreePsSummary, RuntimeWorktreePsSummary>()
  return (id, hostId) => {
    const found = rawGetSummary(id, hostId)
    if (!found || readWorktreePsRowToken(found) === undefined) {
      return found
    }
    let copy = mutableCopies.get(found)
    if (!copy) {
      copy = { ...found, agents: [] }
      mutableCopies.set(found, copy)
      summaries.set(runtimeWorktreePsRowKey(found), copy)
    }
    return copy
  }
}
