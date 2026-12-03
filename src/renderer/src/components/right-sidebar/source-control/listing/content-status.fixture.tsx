import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitArea } from '../commit/commit-area'
import { resolveDropdownItems } from '../panel/source-control-dropdown-items'
import { resolveCommitAreaPrimaryAction } from '../review/source-control-primary-action'
import type { PrimaryActionInputs } from '../review/source-control-primary-action-types'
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
        worktreeId="fixture-workspace"
        groupId={null}
        showComposer={false}
        commitMessage=""
        commitError={null}
        commitFailureRecoveryPrompt={null}
        pushRecovery={null}
        remoteActionError={null}
        commitIdentityPreview={null}
        isCommitting={false}
        isFixingCommitFailureWithAI={false}
        isFixingPushFailureWithAI={false}
        sourceControlAiActionsVisible={false}
        aiAgentConfigured={false}
        isGenerating={false}
        generateError={null}
        stagedCount={0}
        hasPartiallyStagedChanges={false}
        hasUnresolvedConflicts={false}
        isRemoteOperationActive={false}
        inFlightRemoteOpKind={null}
        primaryAction={primaryAction}
        dropdownItems={resolveDropdownItems(inputs)}
        onCommitMessageChange={() => {}}
        onGenerate={() => {}}
        onCancelGenerate={() => {}}
        onFixCommitFailureWithAI={() => false}
        onFixPushFailureWithAI={() => false}
        onOpenCommitIdentitySettings={() => {}}
        onPrimaryAction={() => {}}
        onDropdownAction={() => {}}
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
