import { useCallback } from 'react'
import type { QuickCreationExecutionInput } from '../composer-model'
import type { useQuickCreationExecution } from './quick-creation-execution'
import { resolveQuickCreateLinkedWorkItemPrompt } from '@/lib/work-items/linked-work-item-context'
import { clearComposerMemberBaseBranches } from '@/components/new-workspace/branch-selection/composer-member-base-branches-draft'
import { startInMainCheckout } from '@/lib/workspace/creation/main-checkout/start-in-main-checkout'

type ExecuteQuickCreation = ReturnType<typeof useQuickCreationExecution>['executeQuickCreation']

type QuickMainCheckoutExecutionInput = Pick<
  QuickCreationExecutionInput,
  | 'clearNewWorkspaceDraft'
  | 'createMultiple'
  | 'isSubmissionCancelled'
  | 'onCreated'
  | 'persistDraft'
  | 'prepareQuickSubmit'
  | 'resetForNextCreate'
  | 'selectedRepoExecutionHostId'
  | 'selectedWorkspaceTarget'
> & {
  selectedRepo?: Parameters<typeof startInMainCheckout>[0]['repo'] | null
  executeQuickCreation: ExecuteQuickCreation
}

/** Same contract as executeQuickCreation, but starts the agent in the project's main checkout. */
export function useQuickMainCheckoutExecution(input: QuickMainCheckoutExecutionInput) {
  const {
    clearNewWorkspaceDraft,
    createMultiple,
    executeQuickCreation,
    isSubmissionCancelled,
    onCreated,
    persistDraft,
    prepareQuickSubmit,
    resetForNextCreate,
    selectedRepo,
    selectedRepoExecutionHostId,
    selectedWorkspaceTarget
  } = input

  const executeMainCheckoutStart = useCallback<ExecuteQuickCreation>(
    async (
      smartGitHubResolution,
      requestedAgent,
      workspaceNameSeed,
      workspaceRunContext,
      repoId,
      options,
      handoff,
      memberBaseBranches
    ) => {
      // Why: another repo's run context still needs a new worktree; setup-only means nothing here.
      if (
        !selectedRepo ||
        selectedRepo.id !== repoId ||
        (workspaceRunContext && workspaceRunContext.repoId !== repoId)
      ) {
        return executeQuickCreation(
          smartGitHubResolution,
          requestedAgent,
          workspaceNameSeed,
          workspaceRunContext,
          repoId,
          options,
          handoff,
          memberBaseBranches
        )
      }
      const prepared = await prepareQuickSubmit(
        smartGitHubResolution,
        requestedAgent,
        workspaceNameSeed
      )
      if (!prepared || isSubmissionCancelled()) {
        return
      }
      const { agent, submitLinkedWorkItem, trimmedNote } = prepared
      const { prompt, draftPrompt } = resolveQuickCreateLinkedWorkItemPrompt(
        agent === null ? null : submitLinkedWorkItem,
        trimmedNote
      )
      const started = startInMainCheckout({
        repo: selectedRepo,
        executionHostId: workspaceRunContext?.hostId ?? selectedRepoExecutionHostId ?? undefined,
        agent,
        prompt: draftPrompt ?? prompt,
        promptDelivery: draftPrompt ? 'draft' : 'auto-submit',
        launchSource: 'new_workspace_composer',
        launchChoice: options?.launchChoice,
        launchInputs: options?.launchInputs
      })
      // Why: a refused or failed launch keeps the composer open with the user's input.
      if (!started || !(await started.settled) || isSubmissionCancelled()) {
        return
      }
      if (persistDraft) {
        clearNewWorkspaceDraft()
      }
      clearComposerMemberBaseBranches(
        workspaceRunContext?.projectId ??
          (selectedWorkspaceTarget.status === 'ready'
            ? selectedWorkspaceTarget.target.projectId
            : null)
      )
      if (createMultiple) {
        resetForNextCreate()
      } else {
        onCreated?.()
      }
    },
    [
      clearNewWorkspaceDraft,
      createMultiple,
      executeQuickCreation,
      isSubmissionCancelled,
      onCreated,
      persistDraft,
      prepareQuickSubmit,
      resetForNextCreate,
      selectedRepo,
      selectedRepoExecutionHostId,
      selectedWorkspaceTarget
    ]
  )

  return { executeMainCheckoutStart }
}
