import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { ComposerCreateHandoff } from '@/lib/workspace/creation/composer-create-handoff'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import { doesGitHubLinkedIssueMatchTargetRepo } from '@/lib/workspace/creation/composer-issue-command'
import { canUseIssueCommandForLinkedItemProvider } from '@/lib/workspace/creation/new-workspace'
import type { SetupDecision } from '../../../../../shared/worktree/create-types'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolveComposerBranchNameOverrideForCreate } from '../../../../../shared/new-workspace/composer-branch-selection'
import { resolveFolderSetupSupported } from '@/lib/workspace/creation/setup/folder-setup-support'
import { translate } from '@/i18n/i18n'
import { resolveWorktreeCreateBaseBranch } from '@/runtime/source-control/worktree-creation/worktree-create-base'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { resolveParentBranchBase } from '../workspace-start-point/parent-branch-start-point'
import type { PendingSmartGitHubSubmitResolution } from '../linked-work-items/source-selection-decisions'

export function useQuickSubmitPreparation(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'selectedRepoSlug'
    | 'setupScript'
    | 'quickSubmitSourcePreparation'
  >
) {
  const { enableIssueAutomation, isSubmissionCancelled, preparingWorkspace, settings } =
    groups.composerTargetStore
  const { selectedRepo, selectedRepoExecutionHostId, selectedRepoIsGit } =
    groups.runtimeTargetSelection
  const { name, note, taskSourceContext } = groups.sourceContextState
  const { selectedRepoSlug } = groups
  const {
    branchIntent,
    branchListNamesBranch,
    branchNameOverridePreservesNameEdits,
    parentBranchPrefill
  } = groups.workspaceIdentityState
  const { branchAutoNameRef, stopForSetupChoice } = groups.asyncComposerState
  const { needsChoice, needsRecheck, recheck, resolvedSetupDecision } = groups.setupScript
  const { prepareQuickSubmitSource } = groups.quickSubmitSourcePreparation

  const prepareQuickSubmit = useCallback(
    async (
      smartGitHubResolution: PendingSmartGitHubSubmitResolution,
      requestedAgent: string | null,
      workspaceNameSeed: string,
      handoff?: Pick<ComposerCreateHandoff, 'isHandedOff'>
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
      const setupSupported = supportSettlement.value
      let setup = { resolvedSetupDecision, needsChoice: needsChoice && setupSupported }

      if (setupSupported && needsRecheck) {
        const rechecked = await recheck(isSubmissionCancelled)
        if (!rechecked) {
          return null
        }
        setup = rechecked
      }

      if (setup.needsChoice) {
        stopForSetupChoice(handoff?.isHandedOff())
        return null
      }

      // Hosts that predate folder setup ignore the decision for folders.
      const effectiveSetupDecision: SetupDecision = setup.resolvedSetupDecision ?? 'inherit'
      const submitLinkedWorkItemProvider = submitLinkedWorkItem
        ? getWorkspaceSourceProvider(submitLinkedWorkItem)
        : null
      const issueNumberMatchesTargetRepo =
        submitLinkedWorkItemProvider !== 'github' ||
        doesGitHubLinkedIssueMatchTargetRepo({
          linkedWorkItem: submitLinkedWorkItem,
          taskSourceContext,
          selectedRepo,
          selectedRepoSlug
        })
      // Setup trust applies to folder projects too; the issue command needs a Git repo.
      const hookPreparation: WorktreeCreationRequest['hookPreparation'] = {
        executionHostId: selectedRepoExecutionHostId ?? undefined,
        issueCommand:
          selectedRepoIsGit &&
          enableIssueAutomation &&
          submitLinkedIssueNumber !== null &&
          canUseIssueCommandForLinkedItemProvider(submitLinkedWorkItemProvider) &&
          selectedRepoExecutionHostId &&
          preparingWorkspace
            ? {
                provider: submitLinkedWorkItemProvider,
                issueNumber: submitLinkedIssueNumber,
                artifactUrl: submitLinkedWorkItem?.url ?? null,
                issueNumberMatchesTargetRepo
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
          smartGitHubResolution.kind === 'none' && branchListNamesBranch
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
      enableIssueAutomation,
      isSubmissionCancelled,
      name,
      needsChoice,
      needsRecheck,
      note,
      parentBranchPrefill,
      prepareQuickSubmitSource,
      preparingWorkspace,
      recheck,
      resolvedSetupDecision,
      selectedRepo,
      selectedRepoExecutionHostId,
      selectedRepoIsGit,
      selectedRepoSlug,
      stopForSetupChoice,
      settings,
      taskSourceContext,
      branchListNamesBranch,
      branchAutoNameRef
    ]
  )

  return {
    prepareQuickSubmit
  }
}
