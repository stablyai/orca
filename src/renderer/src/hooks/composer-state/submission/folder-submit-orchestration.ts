import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { resolveFolderSetupSupported } from '@/lib/workspace/creation/setup/folder-setup-support'
import { checkRuntimeGroupHooks } from '@/runtime/repo-hooks/runtime-hooks-client'
import { deriveWorkspaceSetupState } from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { getSetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { useAppStore } from '@/store/index'
import { isWorkspaceStatusAllowedOnHost } from '@/store/workspaces/status/host-workspace-status-columns'
import type { QuickSubmitOptions } from './quick-creation-request'
import type { ComposerGroups } from '../composer-groups'
import { useCallback } from 'react'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { settleComposerSubmit } from '@/lib/workspace/creation/composer-submit-cancellation'
import { isTuiAgentEnabled } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import { toast } from 'sonner'
import { canResolveFolderSmartGitHubSubmit } from '../composer-decisions'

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

export function useFolderSubmitOrchestration(
  groups: Pick<
    ComposerGroups,
    | 'composerTargetStore'
    | 'initialTargetState'
    | 'runtimeTargetSelection'
    | 'sourceContextState'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'derivedComposerState'
    | 'githubSubmitResolution'
    | 'composerNavigationActions'
  >
) {
  const {
    clearNewWorkspaceDraft,
    createFolderWorkspace,
    isSubmissionCancelled,
    onCreated,
    persistDraft,
    settings,
    telemetrySource
  } = groups.composerTargetStore
  const { resolvedInitialWorkspaceStatus, selectedProjectGroup } = groups.initialTargetState
  const { folderSourceRepos, folderTargetIsRemote, folderTargetRuntimeEnvironmentId } =
    groups.runtimeTargetSelection
  const { linkedWorkItem, name, note, taskSourceContext } = groups.sourceContextState
  const { disabledTuiAgents } = groups.workspaceIdentityState
  const { revealSetupChoice, lastAutoNameRef, setCreateError, setCreating } =
    groups.asyncComposerState
  const { groupSetup } = groups.derivedComposerState
  const { resolvePendingSmartGitHubSubmit } = groups.githubSubmitResolution
  const { folderCreateDisabled } = groups.composerNavigationActions

  const submitFolderTarget = useCallback(
    async (requestedAgent: TuiAgent | null, options?: QuickSubmitOptions): Promise<void> => {
      if (!selectedProjectGroup?.parentPath || folderCreateDisabled) {
        return
      }
      setCreateError(null)
      setCreating(true)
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
        const submitLinkedWorkItem = smartGitHubMetadata?.linkedWorkItem ?? linkedWorkItem
        const agent =
          requestedAgent && isTuiAgentEnabled(requestedAgent, disabledTuiAgents)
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
          const inspectedGroup = { ...selectedProjectGroup, hookSettings: inspected.hookSettings }
          const setup = deriveWorkspaceSetupState(
            inspectedGroup,
            getSetupConfig({ ...owner, hookSettings: inspected.hookSettings }, inspected.hooks),
            groupSetup.decision
          )
          if (setup.requiresExplicitSetupChoice && !groupSetup.decision) {
            revealSetupChoice()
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
          setupApproval = confirmed
        }
        const { submitFolderWorkspaceCreate } = await loadFolderWorkspaceComposerSubmit()
        if (isSubmissionCancelled()) {
          return
        }
        const folderWorkspaceCreated = await submitFolderWorkspaceCreate({
          projectGroup: selectedProjectGroup,
          setupSupported,
          setupApproval,
          isCancelled: isSubmissionCancelled,
          name: smartGitHubMetadata?.workspaceName ?? name,
          lastAutoName: lastAutoNameRef.current,
          linkedWorkItem: submitLinkedWorkItem,
          linkedTaskSourceContext: taskSourceContext,
          note,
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
          // A lane's host-only column applies only when creating on that host.
          workspaceStatus:
            resolvedInitialWorkspaceStatus &&
            isWorkspaceStatusAllowedOnHost(
              useAppStore.getState(),
              {
                hostId: getRepoExecutionHostId(selectedProjectGroup),
                runtimeOwnerEnvironmentId: folderTargetRuntimeEnvironmentId
              },
              resolvedInitialWorkspaceStatus
            )
              ? resolvedInitialWorkspaceStatus
              : undefined,
          createFolderWorkspace: (input) =>
            createFolderWorkspace(input, {
              runtimeEnvironmentId: folderTargetRuntimeEnvironmentId
            }),
          onOpenChange: (open) => {
            if (!open) {
              if (persistDraft) {
                clearNewWorkspaceDraft()
              }
              onCreated?.()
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
        if (isSubmissionCancelled()) {
          return
        }
        const formattedError = formatWorkspaceCreateError(error)
        setCreateError(formattedError)
        toast.error(getWorkspaceCreateErrorToastMessage(formattedError))
      } finally {
        setCreating(false)
      }
    },
    [
      groupSetup,
      revealSetupChoice,
      clearNewWorkspaceDraft,
      createFolderWorkspace,
      disabledTuiAgents,
      folderCreateDisabled,
      folderTargetIsRemote,
      folderTargetRuntimeEnvironmentId,
      folderSourceRepos.length,
      isSubmissionCancelled,
      linkedWorkItem,
      name,
      note,
      onCreated,
      persistDraft,
      resolvePendingSmartGitHubSubmit,
      resolvedInitialWorkspaceStatus,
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
