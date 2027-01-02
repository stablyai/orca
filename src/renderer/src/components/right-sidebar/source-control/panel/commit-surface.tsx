import { useStore } from 'zustand'
import { githubCreationImageUploadAddress } from '@/components/github/github-creation-image-upload-address'
import { CreateHostedReviewComposer } from '../../hosted-review/creation/CreateHostedReviewComposer'
import { CommitArea } from '../commit/commit-area'
import { localizedDivergedTwinsNextStep } from '@/lib/source-control/actions/source-control-primary-action'
import { opensInForkParent } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { isStageableStatusEntry } from '#shared/source-control/listing/source-control-discard-all-sequence'
import type { SourceControlPanelReadyProps } from './panel-props'

type SourceControlCommitSurfaceProps = Pick<
  SourceControlPanelReadyProps,
  'activeRepo' | 'model' | 'worktreePath'
> & {
  showGenericEmptyState: boolean
}

/** Create review form when the branch is ready for one; otherwise the commit box and its actions. */
export function SourceControlCommitSurface({
  activeRepo,
  model,
  showGenericEmptyState,
  worktreePath
}: SourceControlCommitSurfaceProps) {
  const {
    createPrIntentNotice,
    directCreatePrAction,
    divergedTwinsNextStep,
    handleCreatePullRequest,
    hostedReviewCreateProvider,
    primaryAction,
    pushRecovery,
    remoteActionError
  } = model
  const commitMessage = useStore(model.operationView, (s) => s.draft)
  const commitMayBeDone = useStore(model.operationView, (s) => s.commitMayBeDone)
  const divergedTwinsNotice = divergedTwinsNextStep
    ? localizedDivergedTwinsNextStep(
        divergedTwinsNextStep,
        model.remoteStatusForActions?.upstreamName
      )
    : null
  const hasListedStageableChange = model.displaySections.some((section) =>
    section.items.some(isStageableStatusEntry)
  )
  // Sync's review stop is the only Sync error shown verbatim (others are rewritten), and the
  // warning line already names its next step; matching on text would break on a language switch.
  const hideTwinsSyncStop =
    divergedTwinsNotice !== null &&
    remoteActionError?.kind === 'sync' &&
    remoteActionError.message === remoteActionError.rawError

  if (directCreatePrAction) {
    return (
      <CreateHostedReviewComposer
        key={`${activeRepo.id}:${model.activeWorktreeId ?? worktreePath}:${model.branchName}`}
        {...model.reviewForm}
        imageUpload={githubCreationImageUploadAddress(
          activeRepo,
          worktreePath,
          hostedReviewCreateProvider,
          model.onPrImageUploadPending
        )}
        provider={hostedReviewCreateProvider}
        toForkParent={opensInForkParent(model.hostedReviewCreation?.fork, activeRepo)}
        branch={model.branchName}
        createError={
          createPrIntentNotice?.tone === 'destructive' ? createPrIntentNotice.message : null
        }
        isCreating={model.isCreatingPr}
        primaryAction={directCreatePrAction}
        dropdownItems={model.dropdownItems}
        onPrimaryAction={(stacked) => {
          void handleCreatePullRequest(stacked)
        }}
        onDropdownAction={model.handleActionInvoke}
      />
    )
  }

  return (
    <CommitArea
      showComposer={!showGenericEmptyState}
      commitMessage={commitMessage}
      onCommitMessageChange={model.updateCommitDraft}
      readiness={{
        stagedCount: model.grouped.staged.length,
        hasPartiallyStagedChanges: model.hasPartiallyStagedChanges,
        hasUnresolvedConflicts: model.unresolvedConflicts.length > 0
      }}
      progress={{
        isStaging: model.isStaging,
        isCommitting: model.isCommitting,
        isCreatingPr: model.isCreatingPr || model.isCreatePrIntentInFlight,
        isCreatePrIntentInFlight: model.isCreatePrIntentInFlight,
        isRemoteOperationActive: model.isRemoteOperationActive || model.isAbortingOperation,
        inFlightRemoteOpKind: model.inFlightRemoteOpKind
      }}
      generator={{
        enabled: model.sourceControlAiActionsVisible,
        agentConfigured: model.resolvedCommitMessageAi?.ok === true,
        isGenerating: model.commitMessageGeneration.isGenerating,
        start: model.commitMessageGeneration.handleGenerateCommitMessageClick,
        cancel: model.commitMessageGeneration.handleCancelGenerate
      }}
      primaryAction={
        primaryAction.kind === 'stage' && (model.isExecutingBulk || !hasListedStageableChange)
          ? { ...primaryAction, disabled: true }
          : primaryAction
      }
      onPrimaryAction={model.handlePrimaryClick}
      dropdownItems={model.dropdownItems}
      onDropdownAction={model.handleActionInvoke}
      divergedTwinsNotice={divergedTwinsNotice}
      notices={{
        commitError: model.commitError,
        commitMayBeDone,
        commitFailureFix: model.commitFailureFix,
        pushRecovery,
        pushFailureFix: model.pushFailureFix,
        recoveryAgent: model.recoveryAgent,
        openAiSettings: model.openSourceControlAiSettings,
        remoteActionError:
          pushRecovery || hideTwinsSyncStop ? null : (remoteActionError?.message ?? null),
        createPrIntentNotice,
        generateError: model.commitMessageGeneration.generateError
      }}
    />
  )
}
