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

export async function loadWorktreePsHelpers() {
  const [
    { collectRuntimeWorktreeAgentSources },
    { buildRuntimeWorktreePsSummaries },
    { applyRuntimeWorktreePsSessionActivity, applyRuntimeWorktreePsTerminalActivity },
    { applyRuntimeWorktreePsUnverifiableTerminals },
    { attachRuntimeWorktreeAgentRows },
    { attachRuntimeWorktreeAgentRowWaits },
    { compareWorktreePs },
    {
      applyRuntimeWorktreeWorkStates,
      buildWorktreeDurableLifecycleSnapshot,
      readWorktreeLifecycleEvidence
    },
    { runtimeWorktreePsRowKey }
  ] = await Promise.all([
    import('./runtime-worktree-agent-sources'),
    import('./runtime-worktree-ps-summaries'),
    import('./runtime-worktree-ps-activity'),
    import('./runtime-worktree-ps-unverifiable-terminals'),
    import('./runtime-worktree-agent-rows'),
    import('./runtime-worktree-agent-row-waits'),
    import('./runtime-worktree-status-projection'),
    import('./runtime-worktree-work-state'),
    import('./runtime-worktree-summary-paths')
  ])
  return {
    collectRuntimeWorktreeAgentSources,
    buildRuntimeWorktreePsSummaries,
    applyRuntimeWorktreePsSessionActivity,
    applyRuntimeWorktreePsTerminalActivity,
    applyRuntimeWorktreePsUnverifiableTerminals,
    attachRuntimeWorktreeAgentRows,
    attachRuntimeWorktreeAgentRowWaits,
    compareWorktreePs,
    applyRuntimeWorktreeWorkStates,
    buildWorktreeDurableLifecycleSnapshot,
    readWorktreeLifecycleEvidence,
    runtimeWorktreePsRowKey
  }
}
