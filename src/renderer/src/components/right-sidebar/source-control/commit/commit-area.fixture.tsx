import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { CommitArea } from './commit-area'
import { resolveCommitAreaPrimaryAction } from '@/lib/source-control/actions/source-control-primary-action'
import type { PrimaryActionInputs } from '@/lib/source-control/actions/source-control-primary-action-types'
import { resolveDropdownItems } from '../panel/source-control-dropdown-items'
import { resolveRemoteActionError } from '../sync/remote-refresh'
import { resolveBlockedCreateReviewNoticeMessage } from '../review/source-control-create-review-blocked-action'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'

function PublishState({
  anotherWorkspace,
  publishing = true,
  staging = false,
  remoteActionError = null
}: {
  anotherWorkspace: boolean
  publishing?: boolean
  staging?: boolean
  remoteActionError?: string | null
}) {
  const inputs = {
    stagedCount: 0,
    hasUnstagedChanges: staging,
    hasStageableChanges: staging,
    hasPartiallyStagedChanges: false,
    hasMessage: false,
    hasUnresolvedConflicts: false,
    isCommitting: false,
    isRemoteOperationActive: publishing,
    isRemoteOperationInAnotherWorktree: anotherWorkspace,
    inFlightRemoteOpKind: publishing && !anotherWorkspace ? 'publish' : null,
    upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
  } satisfies PrimaryActionInputs
  const primaryAction = resolveCommitAreaPrimaryAction(inputs)
  return (
    <CommitArea
      worktreeId="fixture-workspace"
      groupId={null}
      commitMessage=""
      commitError={null}
      commitFailureRecoveryPrompt={null}
      pushRecovery={null}
      remoteActionError={remoteActionError}
      isCommitting={false}
      isStaging={staging}
      isFixingCommitFailureWithAI={false}
      isFixingPushFailureWithAI={false}
      sourceControlAiActionsVisible={false}
      aiAgentConfigured={false}
      isGenerating={false}
      generateError={null}
      stagedCount={0}
      hasPartiallyStagedChanges={false}
      hasUnresolvedConflicts={false}
      isRemoteOperationActive={publishing}
      inFlightRemoteOpKind={inputs.inFlightRemoteOpKind}
      primaryAction={staging ? { ...primaryAction, disabled: true } : primaryAction}
      dropdownItems={resolveDropdownItems(inputs)}
      onCommitMessageChange={() => {}}
      onGenerate={() => {}}
      onCancelGenerate={() => {}}
      onFixCommitFailureWithAI={() => false}
      onFixPushFailureWithAI={() => false}
      onPrimaryAction={() => {}}
      onDropdownAction={() => {}}
    />
  )
}

export const anotherWorkspacePublishing = defineFixture({
  width: 310,
  render: () => <PublishState anotherWorkspace />
})

export const actionDescriptions = defineFixture({
  width: 310,
  render: () => <PublishState anotherWorkspace={false} publishing={false} />,
  interact: (frame) => {
    frame
      .querySelector('button[aria-haspopup="menu"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }
})

export const thisWorkspacePublishing = defineFixture({
  width: 310,
  render: () => <PublishState anotherWorkspace={false} />
})

export const anotherWorkspacePublishingTooltip = defineFixture({
  width: 310,
  render: () => <PublishState anotherWorkspace />,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('span[tabindex="0"]')?.focus()
  }
})

export const stagingInProgress = defineFixture({
  width: 310,
  render: () => <PublishState anotherWorkspace={false} publishing={false} staging />
})

export const narrowAnotherWorkspacePublishing = defineFixture({
  ...anotherWorkspacePublishing,
  width: 220,
  interact: (frame) => {
    const container = frame.querySelector('.px-3')
    if (container && container.scrollWidth > container.clientWidth) {
      throw new Error('Commit actions overflow the minimum sidebar width')
    }
  }
})

export const narrowAnotherWorkspacePublishingTooltip = defineFixture({
  ...anotherWorkspacePublishingTooltip,
  width: 220
})

const LONG_REMOTE_URL =
  'https://git.example.com/acme_platform/services_billing_reconciliation_worker_ledger_snapshot_exports_2024_q3_archive_v2.git/'

// A fetch failure quoting a long remote URL wraps inside the sidebar.
export const longFetchError = defineFixture({
  width: 310,
  render: () => (
    <PublishState
      anotherWorkspace={false}
      publishing={false}
      remoteActionError={resolveRemoteActionError(
        'fetch',
        new Error(
          `fatal: unable to access '${LONG_REMOTE_URL}': Could not resolve host: git.example.com`
        )
      )}
    />
  )
})

/** Clicking Create PR on a blocked branch: the notice names the step the primary button offers. */
function CreatePrBlockedState({ upstreamStatus }: { upstreamStatus: GitUpstreamStatus }) {
  const hostedReviewCreation = {
    provider: 'github' as const,
    review: null,
    canCreate: false,
    blockedReason: 'needs_sync' as const,
    nextAction: 'sync' as const,
    reviewLookupOutcome: 'not_found' as const
  }
  const inputs = {
    stagedCount: 0,
    hasUnstagedChanges: false,
    hasStageableChanges: false,
    hasPartiallyStagedChanges: false,
    hasMessage: false,
    hasUnresolvedConflicts: false,
    isCommitting: false,
    isRemoteOperationActive: false,
    upstreamStatus,
    hostedReviewCreation,
    branchCommitsAhead: 1
  } satisfies PrimaryActionInputs
  const message = resolveBlockedCreateReviewNoticeMessage(
    hostedReviewCreation,
    undefined,
    upstreamStatus
  )
  return (
    <CommitArea
      worktreeId="fixture-workspace"
      groupId={null}
      commitMessage=""
      commitError={null}
      commitFailureRecoveryPrompt={null}
      pushRecovery={null}
      remoteActionError={null}
      createPrIntentNotice={message ? { tone: 'destructive', message } : null}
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
      primaryAction={resolveCommitAreaPrimaryAction(inputs)}
      dropdownItems={resolveDropdownItems(inputs)}
      onCommitMessageChange={() => {}}
      onGenerate={() => {}}
      onCancelGenerate={() => {}}
      onFixCommitFailureWithAI={() => false}
      onFixPushFailureWithAI={() => false}
      onPrimaryAction={() => {}}
      onDropdownAction={() => {}}
    />
  )
}

export const createPrBlockedRebased = defineFixture({
  width: 310,
  render: () => (
    <CreatePrBlockedState
      upstreamStatus={{
        hasUpstream: true,
        upstreamName: 'origin/feature',
        ahead: 2,
        behind: 1,
        behindCommitsArePatchEquivalent: true
      }}
    />
  )
})

export const createPrBlockedBehind = defineFixture({
  width: 310,
  render: () => (
    <CreatePrBlockedState
      upstreamStatus={{ hasUpstream: true, upstreamName: 'origin/feature', ahead: 0, behind: 2 }}
    />
  )
})
