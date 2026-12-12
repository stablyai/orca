// The row a `worktree.ps` listing counts a terminal in, for `viewer`: a teammate's own terminals
// in the row of the Home they run in (the runtime's `ptysVisibleTo` gives the terminals).
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateOfPty } from '../../terminal/records/runtime-terminal-state-records'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'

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
