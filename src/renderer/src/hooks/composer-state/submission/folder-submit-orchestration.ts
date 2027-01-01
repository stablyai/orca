import { pickApprovedSetupHashes } from '#shared/worktree/creation/approved-setup-hashes'
import { resolveQuickCreateLinkedWorkItemPrompt } from '@/lib/work-items/linked-work-item-context'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { resolveFolderSetupSupported } from '@/lib/workspace/creation/setup/folder-setup-support'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { deriveWorkspaceSetupState } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { getSetupConfig } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import { useAppStore } from '@/store/index'
import { setupChangedError, type QuickSubmitOptions } from './quick-creation-request'
import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import { toast } from 'sonner'
import { canResolveFolderSmartGitHubSubmit } from '../composer-decisions'
import { GitHubNumberChoiceNeeded } from '@/lib/work-items/github/group-github-number-lookup'

// Setup trust and the folder create pipeline load on submit; a failed load reports like any create error.
const loadWorkspaceSetupTrust = () =>
  loadChunkWithRetry(() => import('@/lib/workspace/creation/setup/workspace-setup-trust'), {
    reloadKey: 'workspace-setup-trust',
    canRecover: () => false
  })
const loadFolderWorkspaceComposerSubmit = () =>
  loadChunkWithRetry(
    () => import('@/lib/workspace/creation/folder/folder-workspace-composer-submit'),
    { reloadKey: 'folder-workspace-composer-submit', canRecover: () => false }
  )

/** Project groups send the Note as the first message; beside a typed prompt it stays the workspace's note. */
function folderPrompt(
  linkedWorkItem: Parameters<typeof resolveQuickCreateLinkedWorkItemPrompt>[0],
  note: string,
  typedPrompt: string
): { note: string; noteIsPrompt?: true; comment?: string } {
  return typedPrompt.trim()
    ? {
        note: resolveQuickCreateLinkedWorkItemPrompt(linkedWorkItem, '', typedPrompt).prompt,
        noteIsPrompt: true,
        comment: note.trim()
      }
    : { note }
}

// Outside the hook: the React compiler skips a component that throws inside `try`.
function assertSetupUnchanged(changed: boolean): void {
  if (changed) {
    throw setupChangedError()
  }
}

export function useFolderSubmitOrchestration(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'disabledTuiAgents'
    | 'asyncComposerState'
    | 'groupSetup'
    | 'githubSubmitResolution'
    | 'composerNavigationActions'
  >
) {
  const {
    createFolderWorkspace,
    isInFront,
    isSubmissionCancelled,
    onCreated,
    settings,
    telemetrySource
  } = groups.composerTargetStore
  const { selectedProjectGroup } = groups.initialTargetState
  const { folderSourceRepos, folderTargetIsRemote, folderTargetRuntimeEnvironmentId } =
    groups.runtimeTargetSelection
  const { agentPrompt, linkedWorkItem, name, note, taskSourceContext } = groups.sourceContextState
  const { disabledTuiAgents, groupSetup } = groups
  const { stopForSetupChoice, lastAutoNameRef, setCreateError, setCreating } =
    groups.asyncComposerState
  const { pickedNumberItem, resolvePendingSmartGitHubSubmit } = groups.githubSubmitResolution
  const { folderCreateDisabled } = groups.composerNavigationActions

  // oxlint-disable-next-line complexity -- the submit steps run in one order and share its cancellation.
  const submitFolderTarget = useCallback(
    async (requestedAgent: string | null, options?: QuickSubmitOptions): Promise<void> => {
      if (!selectedProjectGroup?.parentPath || folderCreateDisabled) {
        return
      }
      setCreateError(null)
      setCreating(true)
      let folderWorkspaceCreated = false
      try {
        const shouldResolveSmartGitHubSubmit = canResolveFolderSmartGitHubSubmit({
          hasFolderSourceRepos: folderSourceRepos.length > 0
        })
        const smartGitHubSettlement = await settleComposerSubmit(
          shouldResolveSmartGitHubSubmit
            ? resolvePendingSmartGitHubSubmit()
            : Promise.resolve({ kind: 'none' } as const),
          isSubmissionCancelled
        )
        if (smartGitHubSettlement.status === 'cancelled') {
          return
        }
        const smartGitHubResolution = smartGitHubSettlement.value
        const smartGitHubMetadata =
          smartGitHubResolution.kind === 'none' ? null : smartGitHubResolution
        const submitLinkedWorkItem =
          smartGitHubMetadata?.linkedWorkItem ?? pickedNumberItem ?? linkedWorkItem
        const agent =
          requestedAgent &&
          (!isTuiAgent(requestedAgent) || isTuiAgentEnabled(requestedAgent, disabledTuiAgents))
            ? requestedAgent
            : null
        if (isSubmissionCancelled()) {
          return
        }
        const policySettlement = await settleComposerSubmit(
          groupSetup.waitForStartupPolicySave(),
          isSubmissionCancelled
        )
        if (policySettlement.status === 'cancelled' || !policySettlement.value) {
          return
        }
        const owner = projectGroupHookOwner(selectedProjectGroup)
        const setupSupported = await resolveFolderSetupSupported(
          owner,
          PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY
        )
        let setupApproval = {}
        if (owner && setupSupported) {
          const inspected = await checkRuntimeGroupHooks(
            getRepoExecutionHostId(selectedProjectGroup),
            selectedProjectGroup.id
          )
          if (isSubmissionCancelled()) {
            return
          }
          groupSetup.commitHooks(inspected)
          assertSetupUnchanged(groupSetup.isSetupChanged(inspected.hookSettings))
          const inspectedGroup = { ...selectedProjectGroup, hookSettings: inspected.hookSettings }
          const setup = deriveWorkspaceSetupState(
            inspectedGroup,
            getSetupConfig({ ...owner, hookSettings: inspected.hookSettings }, inspected.hooks),
            groupSetup.decision
          )
          if (setup.requiresExplicitSetupChoice && !groupSetup.decision) {
            stopForSetupChoice()
            return
          }
          const { confirmWorkspaceSetupDecision } = await loadWorkspaceSetupTrust()
          const confirmed = await confirmWorkspaceSetupDecision(
            useAppStore.getState,
            owner.id,
            setup.resolvedSetupDecision ?? 'inherit',
            getRepoExecutionHostId(selectedProjectGroup),
            isSubmissionCancelled,
            undefined,
            undefined,
            'workspace',
            inspected.hooks ?? null
          )
          if (confirmed === 'cancelled') {
            return
          }
          setupApproval = {
            setupDecision: confirmed.setupDecision,
            ...pickApprovedSetupHashes(confirmed)
          }
        }
        const { submitFolderWorkspaceCreate } = await loadFolderWorkspaceComposerSubmit()
        if (isSubmissionCancelled()) {
          return
        }
        folderWorkspaceCreated = await submitFolderWorkspaceCreate({
          projectGroup: selectedProjectGroup,
          setupSupported,
          setupApproval,
          isCancelled: isSubmissionCancelled,
          isInFront,
          ...(isInFront
            ? {
                onSending: () => onCreated?.('sending'),
                onUnsent: () => onCreated?.('unsent')
              }
            : {}),
          name: smartGitHubMetadata?.workspaceName ?? name,
          lastAutoName: lastAutoNameRef.current,
          linkedWorkItem: submitLinkedWorkItem,
          // The selected repo need not be the one the picked number belongs to.
          linkedTaskSourceContext: pickedNumberItem ? null : taskSourceContext,
          ...folderPrompt(submitLinkedWorkItem, note, agentPrompt),
          promptImages: options?.promptImages,
          quickAgent: agent,
          launchChoice: options?.launchChoice,
          launchInputs: options?.launchInputs,
          legacyLaunchInputs: options?.legacyLaunchInputs,
          autoRenameBranchFromWork: settings?.autoRenameBranchFromWork,
          settings: settings ?? undefined,
          agentCmdOverrides: settings?.agentCmdOverrides,
          terminalWindowsShell: settings?.terminalWindowsShell,
          isRemote: folderTargetIsRemote,
          launchSource: telemetrySource === 'onboarding' ? 'onboarding' : 'new_workspace_composer',
          runtimeEnvironmentId: folderTargetRuntimeEnvironmentId,
          createFolderWorkspace: (input) =>
            createFolderWorkspace(input, {
              runtimeEnvironmentId: folderTargetRuntimeEnvironmentId
            }),
          onOpenChange: (open) => {
            if (!open) {
              onCreated?.('created')
            }
          }
        })
        if (!folderWorkspaceCreated) {
          setCreateError({
            title: translate(
              'auto.hooks.useComposerState.folderWorkspaceCreateFailedTitle',
              'Folder workspace creation failed'
            ),
            message: translate(
              'auto.hooks.useComposerState.folderWorkspaceCreateFailedMessage',
              'The folder workspace could not be created. Check the error details above, then try again.'
            )
          })
        }
      } catch (error) {
        if (isSubmissionCancelled() || error instanceof GitHubNumberChoiceNeeded) {
          return
        }
        const formattedError = formatWorkspaceCreateError(error)
        setCreateError(formattedError)
        toast.error(getWorkspaceCreateErrorToastMessage(formattedError))
      } finally {
        setCreating(false)
        // The form that would say why, or ask what it still needs, is out of sight.
        if (!folderWorkspaceCreated && isInFront?.() === false) {
          onCreated?.('unsent')
        }
      }
    },
    [
      agentPrompt,
      groupSetup,
      stopForSetupChoice,
      createFolderWorkspace,
      disabledTuiAgents,
      folderCreateDisabled,
      folderTargetIsRemote,
      folderTargetRuntimeEnvironmentId,
      folderSourceRepos.length,
      isInFront,
      isSubmissionCancelled,
      linkedWorkItem,
      name,
      note,
      onCreated,
      pickedNumberItem,
      resolvePendingSmartGitHubSubmit,
      selectedProjectGroup,
      settings,
      taskSourceContext,
      telemetrySource,
      lastAutoNameRef,
      setCreateError,
      setCreating
    ]
  )

  return {
    submitFolderTarget
  }
}
