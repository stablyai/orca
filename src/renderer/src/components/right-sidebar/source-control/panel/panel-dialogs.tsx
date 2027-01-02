import { toast } from 'sonner'
import { BaseRefPicker } from '@/components/source-control/BaseRefPicker'
import { useTranslate } from '@/i18n/use-translate'
import { toastFailedWorkspaceChange } from '@/store/slices/worktrees/metadata/workspace-change-not-saved-toast'
import { resolveSameRepoGitHubLinkedIssueNumber } from '#shared/github/repositories/github-linked-issue-repo-match'
import { readSourceControlLaunchRecipeAgentId } from '#shared/source-control/ai/source-control-launch-agent-selection'
import { SourceControlAgentActionDialog } from '../ai/SourceControlAgentActionDialog'
import { SourceControlTextGenerationDialog } from '../ai/text-generation-dialog'
import { SourceControlDiscardDialog } from '../commit/discard-dialog'
import { ClearNotesDialog } from '../notes/clear-notes-dialog'
import { BaseRefDialog } from './base-ref-dialog'
import type { SourceControlPanelReadyProps } from './panel-props'

/** Every modal the panel can raise, kept outside the scrolling surface so none of them clip. */
export function SourceControlPanelDialogs({
  activeRepo,
  activeWorktree,
  model
}: SourceControlPanelReadyProps) {
  const t = useTranslate()
  const sameRepoLinkedIssue = resolveSameRepoGitHubLinkedIssueNumber({
    meta: activeWorktree,
    repoId: activeWorktree.repoId,
    repo: activeRepo
  })
  const {
    activeConnectionId,
    activeGroupId,
    activeSourceControlLaunchPlatform,
    activeWorktreeId,
    baseRefDialogOpen,
    baseRefOwnedByWorktree,
    cancelPendingDiscard,
    canUsePrimaryBaseRef,
    commitGenerationDialogOpen,
    commitMessageGeneration,
    confirmPendingDiscard,
    getLaunchActionRecipe,
    handleConfirmDiffCommentsClear,
    handleGeneratePullRequestFields,
    handleSaveCommitMessageGenerationDefaults,
    handleSavePullRequestGenerationDefaults,
    isClearingDiffComments,
    normalizedWorktreeBaseRef,
    openSourceControlAiSettings,
    pendingDiffCommentsClearCount,
    pendingDiffCommentsClearDescription,
    pendingDiscard,
    pickedBaseRefSavesToWorktree,
    pickerBaseRef,
    pullRequestGenerationDialogOpen,
    refreshBranchCompare,
    resolveConflictsEditor,
    resolveConflictsComposerOpen,
    resolveConflictsPrompt,
    resolveConflictsRecoveryContext,
    resolvedPendingDiffCommentsClear,
    reviewSetsBaseRef,
    saveLaunchActionDefault,
    setBaseRefDialogOpen,
    setCommitGenerationDialogOpen,
    setPendingDiffCommentsClear,
    setPullRequestGenerationDialogOpen,
    setResolveConflictsComposerOpen,
    settings,
    sourceControlAiActionsVisible,
    sourceControlAiDiscoveryHostKey,
    updateRepo,
    updateWorktreeMeta
  } = model
  const { handleGenerate } = commitMessageGeneration
  const toastFailedDefaultBranch = (updated: boolean): void => {
    if (!updated) {
      toast.error(
        t(
          'auto.components.NewWorkspaceComposerCard.defaultBranchUpdateFailed',
          'Could not update the project default branch. Try again.'
        )
      )
    }
  }

  return (
    <>
      <ClearNotesDialog
        open={resolvedPendingDiffCommentsClear !== null}
        description={pendingDiffCommentsClearDescription}
        count={pendingDiffCommentsClearCount}
        isClearing={isClearingDiffComments}
        onDismiss={() => setPendingDiffCommentsClear(null)}
        onConfirm={() => void handleConfirmDiffCommentsClear()}
      />

      <SourceControlDiscardDialog
        pendingDiscard={pendingDiscard}
        onCancel={cancelPendingDiscard}
        onConfirm={confirmPendingDiscard}
      />

      <BaseRefDialog open={baseRefDialogOpen} onOpenChange={setBaseRefDialogOpen}>
        <BaseRefPicker
          repoId={activeRepo.id}
          hostId={model.scope?.executionHostId ?? undefined}
          currentBaseRef={pickerBaseRef}
          currentBaseRefFromReview={reviewSetsBaseRef}
          currentBaseRefFromWorktree={normalizedWorktreeBaseRef !== null}
          onSelect={(ref) => {
            if (pickedBaseRefSavesToWorktree && activeWorktreeId) {
              void updateWorktreeMeta(activeWorktreeId, { baseRef: ref }).then(
                toastFailedWorkspaceChange
              )
            } else {
              void updateRepo(activeRepo.id, { worktreeBaseRef: ref }).then(
                toastFailedDefaultBranch
              )
            }
            setBaseRefDialogOpen(false)
            window.setTimeout(() => void refreshBranchCompare(), 0)
          }}
          onUsePrimary={
            canUsePrimaryBaseRef
              ? () => {
                  if (baseRefOwnedByWorktree && activeWorktreeId) {
                    void updateWorktreeMeta(activeWorktreeId, { baseRef: undefined }).then(
                      toastFailedWorkspaceChange
                    )
                  } else {
                    void updateRepo(activeRepo.id, { worktreeBaseRef: undefined }).then(
                      toastFailedDefaultBranch
                    )
                  }
                  setBaseRefDialogOpen(false)
                  window.setTimeout(() => void refreshBranchCompare(), 0)
                }
              : undefined
          }
        />
      </BaseRefDialog>

      <SourceControlAgentActionDialog
        open={sourceControlAiActionsVisible && resolveConflictsComposerOpen}
        onOpenChange={setResolveConflictsComposerOpen}
        actionId="resolveConflicts"
        recoveryContext={resolveConflictsRecoveryContext}
        title={t(
          'auto.components.right.sidebar.SourceControl.19652ddd76',
          'Resolve Conflicts With AI'
        )}
        description={t(
          'auto.components.right.sidebar.SourceControl.901140f47d',
          'Review and edit the full command input before starting an agent.'
        )}
        baseCommandInput={resolveConflictsPrompt}
        worktreeId={activeWorktreeId}
        groupId={activeGroupId ?? activeWorktreeId}
        connectionId={activeConnectionId}
        repoId={activeRepo.id}
        promptDelivery="submit-after-ready"
        launchPlatform={activeSourceControlLaunchPlatform}
        launchSource="conflict_resolution"
        savedAgentId={readSourceControlLaunchRecipeAgentId(
          getLaunchActionRecipe('resolveConflicts')
        )}
        savedCommandInputTemplate={
          getLaunchActionRecipe('resolveConflicts').commandInputTemplate ?? null
        }
        savedAgentArgs={getLaunchActionRecipe('resolveConflicts').agentArgs ?? null}
        onSaveAgentDefault={saveLaunchActionDefault}
        onOpenSettings={openSourceControlAiSettings}
        {...resolveConflictsEditor}
        onLaunched={(backgroundWorkspaceId) =>
          !backgroundWorkspaceId &&
          toast.success(
            t(
              'auto.components.right.sidebar.SourceControl.e48caaf0dd',
              'Started an AI agent for the conflicts.'
            )
          )
        }
      />
      <SourceControlTextGenerationDialog
        open={sourceControlAiActionsVisible && commitGenerationDialogOpen}
        onOpenChange={setCommitGenerationDialogOpen}
        actionId="commitMessage"
        title={t(
          'auto.components.right.sidebar.SourceControl.6b122529d4',
          'Generate Commit Message'
        )}
        description={t(
          'auto.components.right.sidebar.SourceControl.f4c766f1ca',
          'Choose the agent and command template for this run.'
        )}
        generateLabel={t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
        settings={settings}
        repo={activeRepo}
        discoveryHostKey={sourceControlAiDiscoveryHostKey}
        linkedIssue={sameRepoLinkedIssue}
        onGenerate={(params) => {
          void handleGenerate({ sourceControlAiResolvedParams: params })
        }}
        onSaveDefaults={handleSaveCommitMessageGenerationDefaults}
      />
      <SourceControlTextGenerationDialog
        open={sourceControlAiActionsVisible && pullRequestGenerationDialogOpen}
        onOpenChange={setPullRequestGenerationDialogOpen}
        actionId="pullRequest"
        title={t(
          'auto.components.right.sidebar.SourceControl.1a6a6e0bc5',
          'Generate Hosted Review Details'
        )}
        description={t(
          'auto.components.right.sidebar.SourceControl.f4c766f1ca',
          'Choose the agent and command template for this run.'
        )}
        generateLabel={t('auto.components.right.sidebar.SourceControl.aee92f8684', 'Generate')}
        settings={settings}
        repo={activeRepo}
        discoveryHostKey={sourceControlAiDiscoveryHostKey}
        linkedIssue={sameRepoLinkedIssue}
        onGenerate={(params) => {
          void handleGeneratePullRequestFields({ sourceControlAiResolvedParams: params })
        }}
        onSaveDefaults={handleSavePullRequestGenerationDefaults}
      />
    </>
  )
}
