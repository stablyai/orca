import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitArea } from '../commit/commit-area'
import { IDLE_COMMIT_AREA } from '../commit/commit-area-fixture-props'
import { resolveDropdownItems } from '../panel/source-control-dropdown-items'
import { resolveCommitAreaPrimaryAction } from '@/lib/source-control/actions/source-control-primary-action'
import type { PrimaryActionInputs } from '@/lib/source-control/actions/source-control-primary-action-types'
import { SourceControlContentStatus } from './content-status'

function CleanEmptyView({ branchBaseRef }: { branchBaseRef: string | null }) {
  const inputs = {
    stagedCount: 0,
    hasUnstagedChanges: false,
    hasStageableChanges: false,
    hasPartiallyStagedChanges: false,
    hasMessage: false,
    hasUnresolvedConflicts: false,
    isCommitting: false,
    isRemoteOperationActive: false,
    isRemoteOperationInAnotherWorktree: false,
    inFlightRemoteOpKind: null,
    upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
  } satisfies PrimaryActionInputs
  const primaryAction = resolveCommitAreaPrimaryAction(inputs)

  return (
    <div className="bg-sidebar">
      <SourceControlContentStatus
        unresolvedConflictCount={0}
        conflictOperation="unknown"
        sourceControlAiActionsVisible={false}
        isRecoveryBusy={false}
        onResolveWithAi={() => {}}
        onReviewConflicts={() => {}}
        repositoryHuge={null}
        worktreeId="fixture-workspace"
        retryScopeKey="fixture-workspace:local"
        onRetryStatus={async () => {}}
        onStageAllChanges={async () => {}}
        isExecutingBulk={false}
        showGenericEmptyState
        normalizedFilter=""
        branchBaseRef={branchBaseRef}
        filterTooLarge={false}
        hasFilteredUncommittedEntries={false}
        hasFilteredBranchEntries={false}
        filterQuery=""
      />
      <CommitArea
        {...IDLE_COMMIT_AREA}
        showComposer={false}
        primaryAction={primaryAction}
        dropdownItems={resolveDropdownItems(inputs)}
      />
    </div>
  )
}

export const emptyCleanNarrow = defineFixture({
  width: 240,
  render: () => <CleanEmptyView branchBaseRef="refs/remotes/origin/main" />
})

export const emptyLongBaseRefNarrow = defineFixture({
  width: 240,
  render: () => (
    <CleanEmptyView branchBaseRef="refs/remotes/origin/feature/very-long-unbroken-release-branch-name-without-spaces-2026" />
  ),
  interact: (frame) => {
    if (frame.scrollWidth > frame.clientWidth) {
      throw new Error('Empty state text overflows the narrow sidebar width')
    }
  }
})
