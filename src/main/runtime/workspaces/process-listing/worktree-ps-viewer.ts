// Whose terminals a `worktree.ps` listing counts: the owner's, and for a teammate their own too,
// counted in the row of the Home they run in.
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { isOwnerPty } from '../../terminal/records/pty-audience'
import {
  teammateOfPty,
  type RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup,
  type RuntimeWorktreePsSummaryLookup
} from './runtime-worktree-summary-paths'

/** The listing's terminals and its row lookup, for `viewer`. */
export function worktreePsView(
  viewer: TabPerson,
  ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>,
  summaries: Parameters<typeof createRuntimeWorktreePsSummaryLookup>[0],
  platformByRepoId: Parameters<typeof buildRuntimeWorktreeSummaryPathIndex>[1]
): {
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getSummary: RuntimeWorktreePsSummaryLookup
} {
  const summaryOf = createRuntimeWorktreePsSummaryLookup(
    summaries,
    buildRuntimeWorktreeSummaryPathIndex(summaries, platformByRepoId)
  )
  const viewersOwn = (worktreeId: string): boolean =>
    viewer !== 'owner' && teammateOfPty({ worktreeId }) === viewer
  return {
    ptysById: new Map(
      [...ptys].filter(([ptyId, pty]) => isOwnerPty(ptyId, pty) || viewersOwn(pty.worktreeId))
    ),
    getSummary: (id, hostId) => summaryOf(viewersOwn(id) ? physicalWorkspaceOf(id) : id, hostId)
  }
}
