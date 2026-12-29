import { snapshotPerforceCopyChoices } from '@/components/perforce-copies/perforce-copy-composer-choice'
import {
  getRepoWorkspaceCreationTargetHint,
  type WorkspaceCreationTargetHint
} from '@/lib/workspace/creation/project-host-workspace-target'
import { canPinProjectHostSetup } from '@/lib/workspace/creation/project-host-workspace-target-legacy'
import { useCallback } from 'react'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import type { QuickSubmitOptions } from './quick-creation-request'
import { findPendingLinkedWorkItemCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { useAppStore } from '@/store/index'
import { getWorkspaceSeedName } from '@/lib/workspace/creation/new-workspace'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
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
    | 'quickCreationExecution'
  >
) {
  const { draftScopeKey, isInFront, isSubmissionCancelled, onCreated, telemetrySource } =
    groups.composerTargetStore
  const {
    isProjectGroupTarget,
    repoId,
    selectedRepo,
    selectedRepoRequiresConnection,
    selectedTargetNeedsVisibleHost,
    selectedWorkspaceTarget
  } = groups.runtimeTargetSelection
  const { agentPrompt, linkedWorkItem, name, note, taskSourceContext } = groups.sourceContextState
  const {
    baseBranch,
    linkedGitLabMR,
    linkedPR,
    parentBranchPrefill,
    parentWorktreeId,
    sourceIntentBlocksCreate
  } = groups.workspaceIdentityState
  const {
    lastAutoNoteRef,
    setCreateError,
    setCreating,
    smartSourceSelectionRef,
    stopForSetupChoice
  } = groups.asyncComposerState
  const { effectiveLinkedPR, fallbackCreatureName, parsedLinkedIssueNumber } =
    groups.derivedComposerState
  const { decision: setupDecision, needsChoice } = groups.setupScript
  const { error: sparseError } = groups.sparseCheckout
  const { resolvePendingSmartGitHubSubmit } = groups.githubSubmitResolution
  const { showProjectRequiredError } = groups.branchStartPointActions
  const { submitFolderTarget } = groups.folderSubmitOrchestration
  const { executeQuickCreation } = groups.quickCreationExecution

  const submitQuick = useCallback(
    async (requestedAgent: TuiAgent | null, options?: QuickSubmitOptions): Promise<void> => {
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
      const source = smartSourceSelectionRef.current
      const initialNoteIsAuto = note === lastAutoNoteRef.current
      const perforceCopyChoices = snapshotPerforceCopyChoices()

      setCreating(true)
      const startPageDraft = options?.startPageDraft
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
          showChatWhilePreparing: options?.launchChoice?.route === 'structured-native-chat',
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
          if (options?.onReopen?.()) {
            return
          }
          const liveSetups = useAppStore.getState().projectHostSetups
          let reopenTarget: WorkspaceCreationTargetHint | undefined
          if (workspaceRunContext) {
            if (
              canPinProjectHostSetup(
                liveSetups,
                workspaceRunContext.projectHostSetupId,
                workspaceRunContext.hostId
              )
            ) {
              reopenTarget = {
                projectId: workspaceRunContext.projectId,
                hostId: workspaceRunContext.hostId,
                projectHostSetupId: workspaceRunContext.projectHostSetupId
              }
            }
          } else {
            const hint = getRepoWorkspaceCreationTargetHint(selectedRepo, liveSetups)
            if (liveSetups.length === 0 || hint.projectHostSetupId) {
              reopenTarget = hint
            }
          }
          useAppStore.getState().openModal('new-workspace-composer', {
            reopened: true,
            prefilledName: name,
            initialRepoId: repoId,
            ...(reopenTarget ? { initialWorkspaceTarget: reopenTarget } : {}),
            ...(parentBranchPrefill
              ? {
                  initialBaseBranch: baseBranch,
                  initialBaseBranchStartPoint: 'parent-branch',
                  initialParentWorktreeId: parentWorktreeId ?? undefined
                }
              : {}),
            linkedWorkItem,
            initialGitHubWorkItem: source?.kind === 'github-pr' ? source.item : null,
            initialNote: note,
            initialNoteIsAuto,
            taskSourceContext,
            telemetrySource,
            ...(agentPrompt ? { initialPrompt: agentPrompt } : {})
          })
        }
      })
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
          { ...options, perforceCopyChoices },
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
        if (isSubmissionCancelled()) {
          return
        }
        const formattedError = formatWorkspaceCreateError(error)
        if (handoff.fail(getWorkspaceCreateErrorToastMessage(formattedError))) {
          return
        }
        setCreateError(formattedError)
        toast.error(getWorkspaceCreateErrorToastMessage(formattedError))
      } finally {
        handoff.dispose()
        setCreating(false)
      }
    },
    [
      agentPrompt,
      baseBranch,
      draftScopeKey,
      effectiveLinkedPR,
      executeQuickCreation,
      fallbackCreatureName,
      isInFront,
      isProjectGroupTarget,
      isSubmissionCancelled,
      lastAutoNoteRef,
      linkedGitLabMR,
      linkedPR,
      linkedWorkItem,
      name,
      note,
      onCreated,
      parentBranchPrefill,
      parentWorktreeId,
      parsedLinkedIssueNumber,
      repoId,
      needsChoice,
      resolvePendingSmartGitHubSubmit,
      selectedRepo,
      selectedRepoRequiresConnection,
      selectedTargetNeedsVisibleHost,
      selectedWorkspaceTarget,
      stopForSetupChoice,
      setCreateError,
      setCreating,
      setupDecision,
      showProjectRequiredError,
      smartSourceSelectionRef,
      sourceIntentBlocksCreate,
      sparseError,
      submitFolderTarget,
      taskSourceContext,
      telemetrySource
    ]
  )

  return { submitQuick }
}
