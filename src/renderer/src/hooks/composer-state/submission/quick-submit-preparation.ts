import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import { canUseIssueCommandForLinkedItemProvider } from '@/lib/workspace/creation/new-workspace'
import { getSetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  deriveWorkspaceSetupState,
  readWorkspaceSetupInspection,
  getComposerSetupInspectionCommit
} from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolveComposerBranchNameOverrideForCreate } from '../../../../../shared/new-workspace/composer-branch-selection'
import {
  resolveClientHookSettingsSupported,
  resolveFolderSetupSupported
} from '@/lib/workspace/creation/setup/folder-setup-support'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { withClientSetupSettings } from '@/store/slices/worktrees/create/client-hook-settings'
import { resolveWorktreeCreateBaseBranch } from '@/runtime/source-control/worktree-creation/worktree-create-base'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { resolveParentBranchBase } from '../workspace-start-point/parent-branch-start-point'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'

export function useQuickSubmitPreparation(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'providerRuntimeSync'
    | 'derivedComposerState'
    | 'quickSubmitSourcePreparation'
  >
) {
  const { enableIssueAutomation, isSubmissionCancelled, settings } = groups.composerTargetStore
  const {
    repoId,
    selectedRepo,
    selectedRepoExecutionHostId,
    selectedRepoHookContextKey,
    selectedRepoIsGit
  } = groups.runtimeTargetSelection
  const { name, note } = groups.sourceContextState
  const { branchIntent, branchNameOverridePreservesNameEdits, parentBranchPrefill, smartNameMode } =
    groups.workspaceIdentityState
  const { branchAutoNameRef, checkedHooksContextKey, revealSetupChoice, setupDecision } =
    groups.asyncComposerState
  const { commitHookCheckIfCurrent, loadHookCheckForRepo } = groups.providerRuntimeSync
  const {
    clientHookSettingsSupport,
    resolvedSetupDecision,
    setupConfig,
    setupSupport,
    setupPolicy
  } = groups.derivedComposerState
  const { prepareQuickSubmitSource } = groups.quickSubmitSourcePreparation

  const prepareQuickSubmit = useCallback(
    async (
      smartGitHubResolution: PendingSmartGitHubSubmitResolution,
      requestedAgent: TuiAgent | null,
      workspaceNameSeed: string
    ) => {
      const source = prepareQuickSubmitSource(
        smartGitHubResolution,
        requestedAgent,
        workspaceNameSeed
      )
      if (!source) {
        return null
      }
      const {
        submitLinkedWorkItem,
        agent,
        submitLinkedIssueNumber,
        submitTitleName,
        nameIsAutoManaged,
        smartGitHubCreateNames,
        workspaceName,
        smartSubmitBaseBranch,
        submitBranchNameOverride
      } = source

      let submitSetupConfig = setupConfig
      let submitSetupPolicy = setupPolicy

      let submitResolvedSetupDecision = resolvedSetupDecision

      // Create re-asks the host so a pending or stale answer can't drop an ask-policy prompt.
      const supportSettlement = await settleComposerSubmit(
        resolveFolderSetupSupported(selectedRepo).catch(() => {
          throw new Error(
            translate(
              'auto.hooks.useComposerState.folderSetupSupportCheckFailed',
              "Couldn't confirm whether this host runs folder setup scripts. Try again."
            )
          )
        }),
        isSubmissionCancelled
      )
      if (supportSettlement.status === 'cancelled') {
        return null
      }
      const submitSetupSupported = supportSettlement.value
      if (!submitSetupSupported) {
        submitSetupConfig = null
      }

      if (
        submitSetupSupported &&
        (clientHookSettingsSupport === 'pending' ||
          setupSupport !== 'supported' ||
          setupPolicy === 'ask') &&
        selectedRepoHookContextKey &&
        (clientHookSettingsSupport === 'pending' ||
          setupSupport !== 'supported' ||
          checkedHooksContextKey !== selectedRepoHookContextKey)
      ) {
        const outcome = await readWorkspaceSetupInspection(
          () => loadHookCheckForRepo(repoId),
          isSubmissionCancelled
        )
        const commit = getComposerSetupInspectionCommit(outcome, 'submit')
        if (!commit || !commitHookCheckIfCurrent(selectedRepoHookContextKey, commit.hooks)) {
          return null
        }
        const clientHookSettingsSupported = await resolveClientHookSettingsSupported(
          selectedRepo
        ).catch(() => false)
        const submitSetupRepo = clientHookSettingsSupported
          ? withClientSetupSettings(selectedRepo, useAppStore.getState().repos)
          : selectedRepo
        const submitSetup = deriveWorkspaceSetupState(
          submitSetupRepo,
          getSetupConfig(submitSetupRepo, commit.hooks),
          setupDecision
        )
        submitSetupConfig = submitSetup.setupConfig
        submitSetupPolicy = submitSetup.setupPolicy
        submitResolvedSetupDecision = submitSetup.resolvedSetupDecision
      }

      if (submitSetupConfig && submitSetupPolicy === 'ask' && !setupDecision) {
        revealSetupChoice()
        return null
      }

      // Hosts that predate folder setup ignore the decision for folders.
      const effectiveSetupDecision: SetupDecision = submitResolvedSetupDecision ?? 'inherit'
      const submitLinkedWorkItemProvider = submitLinkedWorkItem
        ? getWorkspaceSourceProvider(submitLinkedWorkItem)
        : null
      // Setup trust applies to folder projects too; the issue command needs a Git repo.
      const hookPreparation: WorktreeCreationRequest['hookPreparation'] = {
        executionHostId: selectedRepoExecutionHostId ?? undefined,
        issueCommand:
          selectedRepoIsGit &&
          enableIssueAutomation &&
          submitLinkedIssueNumber !== null &&
          canUseIssueCommandForLinkedItemProvider(submitLinkedWorkItemProvider) &&
          selectedRepoExecutionHostId &&
          selectedRepoHookContextKey
            ? {
                provider: submitLinkedWorkItemProvider,
                issueNumber: submitLinkedIssueNumber,
                artifactUrl: submitLinkedWorkItem?.url ?? null
              }
            : undefined
      }

      const linkedLinearIssue =
        submitLinkedWorkItem && submitLinkedWorkItemProvider === 'linear'
          ? submitLinkedWorkItem.linearIdentifier
          : undefined

      const linkedLinearIssueWorkspaceId =
        submitLinkedWorkItem && submitLinkedWorkItemProvider === 'linear'
          ? submitLinkedWorkItem.linearWorkspaceId
          : undefined

      const linkedLinearIssueOrganizationUrlKey =
        submitLinkedWorkItem && submitLinkedWorkItemProvider === 'linear'
          ? submitLinkedWorkItem.linearOrganizationUrlKey
          : undefined

      const effectiveBranchNameOverride = resolveComposerBranchNameOverrideForCreate({
        branchNameOverride: submitBranchNameOverride,
        branchAutoName: branchAutoNameRef.current,
        workspaceName,
        preserveWorkspaceNameEdits:
          smartGitHubResolution.kind === 'pr-start-point' || branchNameOverridePreservesNameEdits,
        createBranchFromWorkspaceName:
          smartGitHubResolution.kind === 'none' && smartNameMode === 'branches'
      })

      const settleSubmitBaseBranch = async (): Promise<string | undefined> => {
        if (!selectedRepoIsGit) {
          return undefined
        }
        if (
          parentBranchPrefill === 'undecided' &&
          smartGitHubResolution.kind !== 'pr-start-point' &&
          smartSubmitBaseBranch &&
          selectedRepo
        ) {
          const decided = await resolveParentBranchBase(
            smartSubmitBaseBranch,
            {
              hostId: getRepoExecutionHostId(selectedRepo),
              repoId: selectedRepo.id,
              pinnedBase: selectedRepo.worktreeBaseRef
            },
            { wakeWslDistro: true }
          )
          return decided.branch
        }
        return resolveWorktreeCreateBaseBranch({ explicitBaseBranch: smartSubmitBaseBranch })
      }
      const baseBranchSettlement = await settleComposerSubmit(
        settleSubmitBaseBranch(),
        isSubmissionCancelled
      )

      if (baseBranchSettlement.status === 'cancelled') {
        return null
      }

      const submitBaseBranch = baseBranchSettlement.value

      const createDisplayName = !nameIsAutoManaged
        ? workspaceName
        : smartGitHubResolution.kind === 'none'
          ? submitTitleName?.displayName
          : smartGitHubCreateNames.displayName

      // Why: quick create shares the blank-name flow; the card needs an explicit marker, not a guess from the title.
      const pendingFirstAgentMessageRename =
        selectedRepoIsGit &&
        settings?.autoRenameBranchFromWork === true &&
        !name.trim() &&
        Boolean(agent) &&
        !effectiveBranchNameOverride &&
        !createDisplayName

      const trimmedNote = note.trim()

      return Object.assign(source, {
        effectiveSetupDecision,
        hookPreparation,
        linkedLinearIssue,
        linkedLinearIssueWorkspaceId,
        linkedLinearIssueOrganizationUrlKey,
        effectiveBranchNameOverride,
        branchIntent:
          smartGitHubResolution.kind === 'none' &&
          (effectiveBranchNameOverride || branchIntent === 'create-new')
            ? branchIntent
            : undefined,
        submitBaseBranch,
        createDisplayName,
        pendingFirstAgentMessageRename,
        trimmedNote
      })
    },
    [
      branchNameOverridePreservesNameEdits,
      branchIntent,
      checkedHooksContextKey,
      clientHookSettingsSupport,
      commitHookCheckIfCurrent,
      enableIssueAutomation,
      isSubmissionCancelled,
      loadHookCheckForRepo,
      name,
      note,
      parentBranchPrefill,
      prepareQuickSubmitSource,
      repoId,
      resolvedSetupDecision,
      selectedRepo,
      selectedRepoExecutionHostId,
      selectedRepoHookContextKey,
      selectedRepoIsGit,
      revealSetupChoice,
      settings,
      setupConfig,
      setupSupport,
      setupDecision,
      setupPolicy,
      smartNameMode,
      branchAutoNameRef
    ]
  )

  return {
    prepareQuickSubmit
  }
}
