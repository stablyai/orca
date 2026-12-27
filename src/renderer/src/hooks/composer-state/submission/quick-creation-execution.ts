import type { ComposerGroups } from '../composer-groups'
import { resolveQuickCreateLinkedWorkItemPrompt } from '@/lib/work-items/linked-work-item-context'
import { useCallback } from 'react'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { useAppStore } from '@/store/index'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import { runBackgroundWorktreeCreation } from '@/lib/workspace/creation/worktree-creation-flow'
import type { ComposerCreateHandoff } from '@/lib/workspace/creation/composer-create-handoff'
import { translate } from '@/i18n/i18n'
import { loadQuickStartupPlan } from './load-quick-startup-plan'
import {
  clearComposerMemberBaseBranches,
  getComposerMemberDraft
} from '@/lib/workspace/creation/composer-member-base-branches-draft'
import {
  buildEphemeralVmRecipeRequest,
  buildQuickCreationRequest,
  type QuickSubmitOptions
} from './quick-creation-request'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'
import { prepareQuickAgentLaunch } from './quick-creation-agent-launch'

export function useQuickCreationExecution(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'setupAgentStartupPolicy'
    | 'derivedComposerState'
    | 'multipleCreateReset'
    | 'quickSubmitPreparation'
  >
) {
  const {
    clearNewWorkspaceDraft,
    isSubmissionCancelled,
    onCreated,
    persistDraft,
    settings,
    telemetrySource
  } = groups.composerTargetStore
  const { resolvedInitialWorkspaceStatus } = groups.initialTargetState
  const {
    ephemeralVmRecipes,
    ephemeralVmsEnabled,
    selectedEphemeralVmRecipeId,
    selectedRepoAgentLaunchFact,
    selectedRepoExecutionHostId,
    selectedRepoIsGit,
    selectedRepoIsRemote,
    selectedRepoTabWindowsShell,
    selectedRepoTarget,
    selectedWorkspaceTarget
  } = groups.runtimeTargetSelection
  const { taskSourceContext } = groups.sourceContextState
  const { linkedGitLabIssue, linkedGitLabMR, parentWorktreeId } = groups.workspaceIdentityState
  const { createMultiple, sparseEnabled } = groups.asyncComposerState
  const { savePolicy: saveSetupAgentStartupPolicy } = groups.setupAgentStartupPolicy
  const { effectivePresetId, normalizedSparseDirectories } = groups.derivedComposerState
  const { resetForNextCreate } = groups.multipleCreateReset
  const { prepareQuickSubmit } = groups.quickSubmitPreparation

  const executeQuickCreation = useCallback(
    async (
      smartGitHubResolution: PendingSmartGitHubSubmitResolution,
      requestedAgent: TuiAgent | null,
      workspaceNameSeed: string,
      workspaceRunContext: WorktreeCreationRequest['workspaceRunContext'],
      repoId: string,
      options?: QuickSubmitOptions,
      handoff?: ComposerCreateHandoff,
      memberDraft?: Pick<WorktreeCreationRequest, 'memberBaseBranches' | 'selectedGitMemberIds'>,
      submittedActiveWorkspace?: WorktreeCreationRequest['submittedActiveWorkspace']
    ): Promise<void> => {
      const activeProjectId =
        workspaceRunContext?.projectId ??
        (selectedWorkspaceTarget.status === 'ready'
          ? selectedWorkspaceTarget.target.projectId
          : null)
      const { memberBaseBranches, selectedGitMemberIds } =
        memberDraft ?? getComposerMemberDraft(activeProjectId)
      const prepared = await prepareQuickSubmit(
        smartGitHubResolution,
        requestedAgent,
        workspaceNameSeed
      )

      if (!prepared) {
        return
      }

      const {
        submitLinkedWorkItem,
        agent,
        submitLinkedIssueNumber,
        submitLinkedPR,
        workspaceName,
        nameWasGenerated,
        nameIsAutoManaged,
        submitCompareBaseRef,
        submitPushTarget,
        effectiveSetupDecision,
        hookPreparation,
        linkedLinearIssue,
        linkedLinearIssueWorkspaceId,
        linkedLinearIssueOrganizationUrlKey,
        effectiveBranchNameOverride,
        branchIntent,
        submitBaseBranch,
        createDisplayName,
        pendingFirstAgentMessageRename,
        trimmedNote
      } = prepared

      const agentLaunch = await prepareQuickAgentLaunch(agent, repoId, options?.launchChoice)
      if (!agentLaunch) {
        return
      }

      const promptLinkedWorkItem = agent === null ? null : submitLinkedWorkItem

      const { prompt: quickPrompt, draftPrompt: quickDraftPrompt } =
        resolveQuickCreateLinkedWorkItemPrompt(promptLinkedWorkItem, trimmedNote)

      const startupPolicySettlement = await settleComposerSubmit(
        saveSetupAgentStartupPolicy(),
        isSubmissionCancelled
      )

      if (startupPolicySettlement.status === 'cancelled') {
        return
      }

      if (!startupPolicySettlement.value) {
        throw new Error(
          translate(
            'auto.hooks.useComposerState.setupAgentStartupPolicySaveFailed',
            'Failed to save setup startup behavior.'
          )
        )
      }

      const activeEphemeralVmRecipeId = ephemeralVmsEnabled ? selectedEphemeralVmRecipeId : null

      const ephemeralVmRecipe = buildEphemeralVmRecipeRequest(
        repoId,
        activeEphemeralVmRecipeId,
        ephemeralVmRecipes,
        selectedWorkspaceTarget
      )

      const promptDelivery = quickDraftPrompt ? 'draft' : 'auto-submit'
      // Why: the verdict is persisted on the request as data and re-entered once the worktree exists.
      const launch = agentLaunch.resolveRoutes({
        kind: selectedRepoIsGit ? 'git-worktree' : 'folder',
        executionHostId: ephemeralVmRecipe
          ? 'runtime:pending-ephemeral-vm'
          : (workspaceRunContext?.hostId ?? selectedRepoExecutionHostId ?? undefined),
        prompt: quickDraftPrompt ?? quickPrompt,
        promptDelivery
      })

      const { prepareQuickComposerStartup } = await loadQuickStartupPlan()
      const quickStartup = await prepareQuickComposerStartup({
        agent,
        linkedWorkItem: submitLinkedWorkItem,
        note: trimmedNote,
        repoId,
        executionHostId: selectedRepoExecutionHostId,
        settings,
        launchHost: selectedRepoAgentLaunchFact,
        tabWindowsShell: selectedRepoTabWindowsShell,
        isRemote: selectedRepoIsRemote,
        telemetrySource,
        route: launch.agentLaunchRoute,
        launchInputs: options?.launchInputs,
        claudeAccountId: agentLaunch.claudeAccountId,
        legacyLaunchInputs: options?.legacyLaunchInputs,
        ephemeralVm: Boolean(ephemeralVmRecipe)
      })

      if (isSubmissionCancelled()) {
        return
      }
      if (quickStartup.creationStartup) {
        quickStartup.creationStartup.onLegacyPreparationFailure =
          options?.onLegacyPreparationFailure
      }
      const request = buildQuickCreationRequest({
        repoId,
        ephemeralVmRecipe,
        indeterminateProgress:
          Boolean(activeEphemeralVmRecipeId) || selectedRepoTarget?.kind === 'environment',
        taskSourceContext,
        linkedWorkItem: submitLinkedWorkItem,
        workspaceRunContext,
        workspaceName,
        nameWasGenerated,
        displayName: createDisplayName,
        displayNameKind: createDisplayName ? (nameIsAutoManaged ? 'generated' : 'user') : undefined,
        selectedRepoIsGit,
        baseBranch: submitBaseBranch,
        memberBaseBranches,
        selectedGitMemberIds,
        compareBaseRef: submitCompareBaseRef,
        setupDecision: effectiveSetupDecision,
        sparseDirectories: selectedRepoIsGit && sparseEnabled ? normalizedSparseDirectories : null,
        sparsePresetId: effectivePresetId,
        telemetrySource,
        linkedIssue: submitLinkedIssueNumber,
        linkedPR: submitLinkedPR,
        pushTarget: submitPushTarget,
        agent,
        ...launch,
        launchInputs: options?.launchInputs,
        legacyLaunchInputs: options?.legacyLaunchInputs,
        creationStartup: quickStartup.creationStartup,
        linkedLinearIssue,
        linkedLinearIssueWorkspaceId,
        linkedLinearIssueOrganizationUrlKey,
        branchNameOverride: effectiveBranchNameOverride,
        branchIntent,
        parentWorktreeId,
        submittedActiveWorkspace,
        // A lane's host-only column applies only when creating on that host.
        workspaceStatus:
          resolvedInitialWorkspaceStatus &&
          isWorkspaceStatusAllowedOnHost(
            useAppStore.getState(),
            {
              hostId: workspaceRunContext?.hostId ?? selectedRepoExecutionHostId,
              runtimeOwnerEnvironmentId:
                selectedRepoTarget?.kind === 'environment' ? selectedRepoTarget.environmentId : null
            },
            resolvedInitialWorkspaceStatus
          )
            ? resolvedInitialWorkspaceStatus
            : undefined,
        linkedGitLabMR,
        linkedGitLabIssue,
        includeGitLabLinks:
          smartGitHubResolution.kind === 'none' || submitLinkedWorkItem?.type === 'mr',
        startup: quickStartup.backendStartup,
        hookPreparation: ephemeralVmRecipe
          ? {
              ...hookPreparation,
              executionHostId: selectedRepoExecutionHostId ?? undefined,
              confirmVmRecipe: true
            }
          : hookPreparation,
        pendingFirstAgentMessageRename,
        note: trimmedNote,
        startupPlan: quickStartup.startupPlan,
        quickPrompt,
        launchDraftPrompt: quickDraftPrompt,
        promptDelivery,
        quickTelemetry: quickStartup.telemetry,
        suppressTerminalFocusOnCompletion: createMultiple,
        setupOnly: options?.setupOnly === true
      })

      if (isSubmissionCancelled()) {
        return
      }

      if (persistDraft) {
        clearNewWorkspaceDraft()
      }
      clearComposerMemberBaseBranches(activeProjectId)

      if (handoff) {
        handoff.start(request)
      } else {
        runBackgroundWorktreeCreation(request)
      }

      // The composer already closed at handoff; closing again could dismiss a newer modal.
      if (handoff?.isHandedOff()) {
        return
      }

      if (createMultiple) {
        resetForNextCreate()
      } else {
        onCreated?.()
      }
    },
    [
      clearNewWorkspaceDraft,
      createMultiple,
      effectivePresetId,
      ephemeralVmRecipes,
      ephemeralVmsEnabled,
      isSubmissionCancelled,
      linkedGitLabIssue,
      linkedGitLabMR,
      normalizedSparseDirectories,
      onCreated,
      parentWorktreeId,
      persistDraft,
      prepareQuickSubmit,
      resetForNextCreate,
      resolvedInitialWorkspaceStatus,
      saveSetupAgentStartupPolicy,
      selectedEphemeralVmRecipeId,
      selectedRepoAgentLaunchFact,
      selectedRepoExecutionHostId,
      selectedRepoIsGit,
      selectedRepoIsRemote,
      selectedRepoTabWindowsShell,
      selectedRepoTarget,
      selectedWorkspaceTarget,
      settings,
      sparseEnabled,
      taskSourceContext,
      telemetrySource
    ]
  )

  return { executeQuickCreation }
}
