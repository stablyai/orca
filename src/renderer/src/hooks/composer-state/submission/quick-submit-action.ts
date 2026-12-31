import { useCallback } from 'react'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { QuickSubmitOptions } from './quick-creation-request'
import { findPendingLinkedWorkItemCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { useAppStore } from '@/store/index'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage,
  nameFailedWorkspace,
  type WorkspaceCreateErrorDisplay
} from '@/lib/workspace/creation/workspace-create-error-format'
import { toast } from 'sonner'
import { scheduleComposerCreateHandoff } from '@/lib/workspace/creation/composer-create-handoff'
import { getComposerMemberDraft } from '@/lib/workspace/creation/composer-member-base-branches-draft'

import type { ComposerGroups } from '../composer-groups'

export function useQuickSubmitAction(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'derivedComposerState'
    | 'setupScript'
    | 'sparseCheckout'
    | 'githubSubmitResolution'
    | 'branchStartPointActions'
    | 'folderSubmitOrchestration'
    | 'multipleCreateReset'
    | 'quickCreationExecution'
  >
) {
  const { draftScopeKey, isInFront, isSubmissionCancelled, onCreated } = groups.composerTargetStore
  const {
    isProjectGroupTarget,
    repoId,
    selectedRepo,
    selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost,
    selectedWorkspaceTarget
  } = groups.runtimeTargetSelection
  const { name } = groups.sourceContextState
  const { linkedGitLabMR, linkedPR, sourceIntentBlocksCreate } = groups.workspaceIdentityState
  const { setCreateError, setCreating, stopForSetupChoice } = groups.asyncComposerState
  const { effectiveLinkedPR, fallbackCreatureName, parsedLinkedIssueNumber } =
    groups.derivedComposerState
  const { decision: setupDecision, needsChoice } = groups.setupScript
  const { error: sparseError } = groups.sparseCheckout
  const { resolvePendingSmartGitHubSubmit } = groups.githubSubmitResolution
  const { showProjectRequiredError } = groups.branchStartPointActions
  const { submitFolderTarget } = groups.folderSubmitOrchestration
  const { returnSentTexts, takeSentTexts } = groups.multipleCreateReset
  const { executeQuickCreation } = groups.quickCreationExecution

  const submitQuick = useCallback(
    async (requestedAgent: string | null, options: QuickSubmitOptions): Promise<void> => {
      if (isProjectGroupTarget) {
        await submitFolderTarget(requestedAgent, options)
        return
      }

      const workspaceNameSeed = getWorkspaceSeedName({
        explicitName: name,
        linkedIssueNumber: parsedLinkedIssueNumber,
        linkedPR,
        linkedGitLabMR,
        fallbackName: fallbackCreatureName
      })

      if (!repoId || !selectedRepo) {
        showProjectRequiredError()
        return
      }

      if (
        !workspaceNameSeed ||
        sourceIntentBlocksCreate ||
        selectedRepoRequiresConnection ||
        selectedTargetNeedsVisibleHost ||
        sparseError !== null
      ) {
        return
      }

      const workspaceRunContext: WorktreeCreationRequest['workspaceRunContext'] =
        selectedWorkspaceTarget.status === 'ready'
          ? {
              kind: 'workspace-run',
              projectId: selectedWorkspaceTarget.target.projectId,
              hostId: selectedWorkspaceTarget.target.hostId,
              projectHostSetupId: selectedWorkspaceTarget.target.projectHostSetupId,
              repoId: selectedWorkspaceTarget.target.repoId,
              path: selectedWorkspaceTarget.target.repo.path
            }
          : null

      const liveStore = useAppStore.getState()

      const pendingCreationId = findPendingLinkedWorkItemCreationId(
        liveStore.pendingWorktreeCreations,
        {
          repoId,
          ...(parsedLinkedIssueNumber != null ? { linkedIssue: parsedLinkedIssueNumber } : {}),
          ...(effectiveLinkedPR != null ? { linkedPR: effectiveLinkedPR } : {}),
          workspaceRunContext
        }
      )

      if (pendingCreationId) {
        if (isInFront?.() !== false) {
          liveStore.updatePendingWorktreeCreation(pendingCreationId, { loaderVisible: true })
          liveStore.setActivePendingWorktreeCreation(pendingCreationId)
          liveStore.setActiveView('terminal')
          liveStore.setSidebarOpen(true)
        }
        onCreated?.('elsewhere')
        return
      }

      if (needsChoice) {
        // The Run/Skip choice lives in Advanced; reveal it rather than refuse silently.
        stopForSetupChoice()
        return
      }

      setCreateError(null)

      // Snapshot per-member base-branch overrides synchronously before scheduling the 1.5s handoff,
      // which can close & unmount the composer while resolvePendingSmartGitHubSubmit() is still in flight.
      const activeProjectId =
        workspaceRunContext?.projectId ??
        (selectedWorkspaceTarget.status === 'ready'
          ? selectedWorkspaceTarget.target.projectId
          : null) ??
        useAppStore.getState().projectHostSetups.find((entry) => entry.repoId === repoId)
          ?.projectId ??
        null
      const memberDraft = getComposerMemberDraft(draftScopeKey, activeProjectId)

      setCreating(true)
      takeSentTexts()
      const startPageDraft = options.startPageDraft
      const handoff = scheduleComposerCreateHandoff({
        stagingRequest: {
          repoId,
          workspaceRunContext,
          name: workspaceNameSeed,
          nameWasGenerated: !name.trim() && workspaceNameSeed === fallbackCreatureName,
          ...(parsedLinkedIssueNumber != null ? { linkedIssue: parsedLinkedIssueNumber } : {}),
          ...(effectiveLinkedPR != null ? { linkedPR: effectiveLinkedPR } : {}),
          setupDecision: setupDecision ?? 'inherit',
          agent: requestedAgent,
          showChatWhilePreparing: options.launchChoice?.route === 'structured-native-chat',
          pendingFirstAgentMessageRename: false,
          note: '',
          startupPlan: null,
          quickPrompt: '',
          quickTelemetry: null,
          ...(startPageDraft ? { startPageDraft } : {})
        },
        // Why: closing (even under "Create more") keeps a later dismiss from cancelling this submit.
        onHandOff: () => onCreated?.('creating'),
        isCancelled: isSubmissionCancelled,
        isInFront,
        reopenComposer: () => {
          if (!options.onReopen?.()) {
            options.openForm()
          }
        }
      })
      let failure: WorkspaceCreateErrorDisplay | null = null
      try {
        const smartGitHubSettlement = await settleComposerSubmit(
          resolvePendingSmartGitHubSubmit(),
          isSubmissionCancelled
        )
        if (smartGitHubSettlement.status === 'cancelled') {
          return
        }
        await executeQuickCreation(
          smartGitHubSettlement.value,
          requestedAgent,
          workspaceNameSeed,
          workspaceRunContext,
          repoId,
          options,
          startPageDraft
            ? {
                ...handoff,
                start: (request) => handoff.start({ ...request, startPageDraft })
              }
            : handoff,
          memberDraft,
          {
            activeWorkspaceKey: liveStore.activeWorkspaceKey,
            activeWorkspaceExecutionHostId: liveStore.activeWorkspaceExecutionHostId
          }
        )
      } catch (error) {
        if (!isSubmissionCancelled()) {
          failure = formatWorkspaceCreateError(error)
        }
      } finally {
        // The setup question stops a create without a failure.
        const shown = returnSentTexts() ? failure : nameFailedWorkspace(workspaceNameSeed, failure)
        if (shown) {
          const message = getWorkspaceCreateErrorToastMessage(shown)
          if (failure) {
            handoff.fail(message)
          }
          // Once handed over, the form is closed and the sidebar row tells the outcome.
          if (!handoff.isHandedOff()) {
            setCreateError(shown)
            if (failure) {
              toast.error(message)
            }
          }
        }
        handoff.dispose()
        setCreating(false)
      }
    },
    [
      draftScopeKey,
      effectiveLinkedPR,
      executeQuickCreation,
      fallbackCreatureName,
      isInFront,
      isProjectGroupTarget,
      isSubmissionCancelled,
      linkedGitLabMR,
      linkedPR,
      name,
      onCreated,
      parsedLinkedIssueNumber,
      repoId,
      needsChoice,
      resolvePendingSmartGitHubSubmit,
      returnSentTexts,
      selectedRepo,
      selectedRepoRequiresConnection,
      selectedTargetNeedsVisibleHost,
      selectedWorkspaceTarget,
      stopForSetupChoice,
      setCreateError,
      setCreating,
      setupDecision,
      showProjectRequiredError,
      sourceIntentBlocksCreate,
      sparseError,
      submitFolderTarget,
      takeSentTexts
    ]
  )

  return { submitQuick }
}
