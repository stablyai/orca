import { hasComposerModalUnsavedDraft, type ComposerModalData } from './composer-modal-data'
import { toast } from 'sonner'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentChoicePending } from '@/lib/agent-session/launch/inventory/host-chat-program'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  useManageHostsSettingsAction,
  useManageProjectsSettingsAction
} from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  AgentSettingsDialog,
  DirectWorkItemSetupDialog,
  HostedAddRepoDialog
} from './composer-lazy-dialogs'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NewWorkspaceComposerDialog } from './NewWorkspaceComposerDialog'
import NewWorkspaceComposerCard from '@/components/new-workspace/composer/NewWorkspaceComposerCard'
import { restoreAgentSettingsInvoker } from '@/components/agent/restore-agent-settings-invoker'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useComposerHostedAddProject } from '../project-selection/use-composer-hosted-add-project'
import { useComposerState } from '@/hooks/useComposerState'
import {
  composerAgentSetupAvailable,
  composerFolderTarget,
  composerLaunchWorkspace,
  quickWorkspacePickerInputs
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  pickQuickWorkspaceAgent,
  resolveQuickWorkspaceAgentSelection
} from '../../../../../shared/agent-launch/catalog/quick-workspace-agent-selection'
import { useAgentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { shouldAllowComposerEnterSubmitTarget } from '@/lib/workspace/creation/new-workspace-enter-guard'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import '@/components/sidebar/workspace-creation/folder/folder-workspace-source-repos'
import { getFolderWorkspacePrimaryActionLabel } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { useComposerAgentPreferences } from './use-composer-agent-preferences'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { appStoreActions } from '@/store/actions'

export default function NewWorkspaceComposerModal({
  opener
}: {
  opener?: HTMLElement | null
}): React.JSX.Element | null {
  const visible = useAppStoreKey('activeModal', (s) => s === 'new-workspace-composer')
  const modalData: ComposerModalData | undefined = useAppStoreKey('modalData')

  if (!visible) {
    return null
  }
  if (modalData?.directSetup) {
    return (
      <Suspense fallback={null}>
        <DirectWorkItemSetupDialog key={modalData.directSetup.id} request={modalData.directSetup} />
      </Suspense>
    )
  }

  return (
    <ComposerModalBody
      modalData={modalData ?? {}}
      opener={opener}
      onClose={appStoreActions.closeModal}
    />
  )
}

function ComposerModalBody({
  modalData,
  opener,
  onClose
}: {
  modalData: ComposerModalData
  opener: HTMLElement | null | undefined
  onClose: () => void
}): React.JSX.Element {
  const submitCancelledRef = useRef(false)
  const handleDismiss = useCallback(() => {
    submitCancelledRef.current = true
    onClose()
  }, [onClose])
  const isSubmissionCancelled = useCallback(() => submitCancelledRef.current, [])

  return (
    <NewWorkspaceComposerDialog
      opener={opener}
      onDismiss={handleDismiss}
      wasDismissed={isSubmissionCancelled}
    >
      <QuickTabBody
        modalData={modalData}
        onClose={onClose}
        isSubmissionCancelled={isSubmissionCancelled}
      />
    </NewWorkspaceComposerDialog>
  )
}

function QuickTabBody({
  modalData,
  onClose,
  isSubmissionCancelled
}: {
  modalData: ComposerModalData
  onClose: () => void
  isSubmissionCancelled: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const {
    cardProps,
    composerRef,
    onComposerNodeChange,
    nameInputRef,
    submitQuick,
    createDisabled: formDisabled,
    selectAddedProjectRepo,
    selectAddedProjectGroup
  } = useComposerState({
    initialName: modalData.prefilledName ?? '',
    // Quick create ignores legacy prompt-prefill payloads.
    initialPrompt: '',
    initialNote: modalData.recovery?.note,
    initialLinkedWorkItem: modalData.linkedWorkItem ?? null,
    initialGitHubWorkItem: modalData.initialGitHubWorkItem ?? null,
    initialTaskSourceContext: modalData.taskSourceContext ?? null,
    initialWorkspaceTarget: modalData.initialWorkspaceTarget ?? null,
    initialRepoId: modalData.initialRepoId,
    initialEphemeralVmRecipeId: modalData.initialEphemeralVmRecipeId,
    initialProjectGroupId: modalData.initialProjectGroupId,
    initialWorkspaceStatus: modalData.initialWorkspaceStatus,
    initialParentWorktreeId: modalData.initialParentWorktreeId,
    ...(modalData.initialBaseBranch ? { initialBaseBranch: modalData.initialBaseBranch } : {}),
    initialBaseBranchStartPoint: modalData.initialBaseBranchStartPoint,
    persistDraft: false,
    onCreated: onClose,
    isSubmissionCancelled,
    ...(modalData.telemetrySource ? { telemetrySource: modalData.telemetrySource } : {}),
    enableIssueAutomation: modalData.enableIssueAutomation === true
  })
  // Layer agent settings over the composer so edits retain the typed workspace/repo selection.
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false)
  const agentSettingsMounted = useLatchedOpen(agentSettingsOpen)
  const agentSettingsInvoker = useRef<HTMLButtonElement | null>(null)
  // User picks outrank newly detected preferences. Derive from an override so detection stays current without an effect-driven extra commit.
  const [quickAgentOverride, setQuickAgentOverride] = useState<TuiAgent | null | undefined>(
    modalData.recovery?.agent
  )
  // The picker rows' workspace when known, so the offered list and the rows read one host.
  const launchWorkspace =
    cardProps.agentRows?.target.workspace ?? composerLaunchWorkspace(cardProps)
  const offeredAgentIds = useAgentsOfferedForLaunch(launchWorkspace, cardProps.detectedAgentIds)
  const detected = cardProps.detectedAgentIds ? [...cardProps.detectedAgentIds] : null
  const choicePending = (agent: TuiAgent): boolean =>
    agentChoicePending(useAppStore.getState(), agent, launchWorkspace, detected)
  const observation = useAgentMenuObservation(
    cardProps.agentRows?.target ?? null,
    Boolean(cardProps.agentRows),
    cardProps.agentRows?.detectionTarget
  )
  const { disabledTuiAgents: hostDisabled } = observation.preferences
  const agentPreferences = useComposerAgentPreferences(observation, settings)
  // Pending discovery preserves the existing catalog fallback; current facts settle the default.
  const preferredQuickAgent = pickQuickWorkspaceAgent(
    agentPreferences.defaultTuiAgent,
    cardProps.detectedAgentIds,
    agentPreferences.disabledTuiAgents,
    offeredAgentIds,
    choicePending
  )
  // Why keyed by agent: a fallback agent must not carry the pick's surface.
  const [quickAgentPick, setQuickAgentPick] = useState<
    Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
  >(modalData.recovery ?? { agent: null })
  // Detection can briefly omit the picked CLI; selectionFor blocks Create until it returns.
  const pickedForTarget =
    quickAgentPick.agent === quickAgentOverride &&
    quickAgentPick.contextKey === observation.contextKey
  // Derived, never stored: a fallback must not erase the pick.
  const { quickAgent } = resolveQuickWorkspaceAgentSelection({
    quickAgentOverride,
    preferredQuickAgent,
    detectedAgentIds: cardProps.detectedAgentIds,
    offeredAgentIds,
    keepUnavailableOverride:
      pickedForTarget || Boolean(quickAgentOverride && choicePending(quickAgentOverride)),
    disabledTuiAgents: hostDisabled
  })
  const chipAgentIds =
    offeredAgentIds &&
    new Set([...offeredAgentIds, ...(quickAgent && choicePending(quickAgent) ? [quickAgent] : [])])
  const pickerDraft =
    quickAgentPick.agent === quickAgent && quickAgentPick.contextKey === observation.contextKey
      ? quickAgentPick.draft
      : undefined
  const quickAgentSurface = quickAgentPick.agent === quickAgent ? quickAgentPick.surface : undefined
  const launchSelection = observation.selectionFor(quickAgent, quickAgentSurface)
  const createDisabled = formDisabled || !launchSelection.ready

  const handleQuickAgentChange = useCallback(
    (
      agent: TuiAgent | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      setQuickAgentOverride(agent)
      setQuickAgentPick({ agent, surface, draft, entry, contextKey: observation.contextKey })
    },
    [observation.contextKey]
  )

  const handleCreate = useCallback(async (): Promise<void> => {
    if (createDisabled) {
      return
    }
    await submitQuick(quickAgent, {
      // Blank Terminal is the setup-only create: no agent, and no extra shell beside setup.
      setupOnly: quickAgent === null,
      launchChoice: launchSelection.choice,
      onLegacyPreparationFailure: (error) => {
        if (isSubmissionCancelled()) {
          return
        }
        const snapshot = {
          ...modalData,
          prefilledName: cardProps.name,
          initialRepoId: cardProps.repoId,
          initialBaseBranch: cardProps.baseBranch,
          // A branch or review picked as the source since then owns the base and its pill.
          initialBaseBranchStartPoint:
            modalData.initialBaseBranchStartPoint &&
            !['branch', 'github-pr', 'gitlab-mr'].includes(cardProps.smartNameSelection?.kind ?? '')
              ? 'chosen'
              : undefined,
          initialWorkspaceTarget:
            cardProps.selectedProjectId && cardProps.selectedRepoExecutionHostId
              ? {
                  projectId: cardProps.selectedProjectId,
                  hostId: cardProps.selectedRepoExecutionHostId,
                  projectHostSetupId: cardProps.selectedProjectHostSetupId ?? null
                }
              : modalData.initialWorkspaceTarget,
          linkedWorkItem: cardProps.linkedWorkItem,
          recovery: { ...quickAgentPick, agent: quickAgent, note: cardProps.note }
        }
        toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
          action: {
            label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
            onClick: () => {
              if (!isSubmissionCancelled() && useAppStore.getState().activeModal === 'none') {
                useAppStore.getState().openModal('new-workspace-composer', snapshot)
              }
            }
          }
        })
      },
      ...quickWorkspacePickerInputs(
        pickerDraft,
        quickAgentPick.entry,
        launchSelection.choice?.executionHostId
      )
    })
  }, [
    createDisabled,
    quickAgent,
    launchSelection.choice,
    submitQuick,
    pickerDraft,
    quickAgentPick,
    isSubmissionCancelled,
    modalData,
    cardProps
  ])
  const addProject = useComposerHostedAddProject({
    nameInputRef,
    selectAddedProjectRepo,
    selectAddedProjectGroup
  })
  const isFolderWorkspaceTarget =
    cardProps.projectOptions.find((option) => option.id === cardProps.selectedProjectId)?.kind ===
    'project-group'
  const primaryActionLabel = isFolderWorkspaceTarget
    ? getFolderWorkspacePrimaryActionLabel(t)
    : cardProps.selectedRepoIsGit
      ? t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')
      : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')

  // Let Radix own Escape for the topmost layer. This dialog auto-focuses input, so page-style blur-first handling swallowed its first Escape.
  const nestedDialogOpen =
    agentSettingsOpen || addProject.addProjectOpen || addProject.nestedDialogCount > 0
  useEffect(() => {
    if (nestedDialogOpen) {
      // Nested dialogs own input; never submit the underlying composer through this capture handler.
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Creation uses the screen submit chord, outside configurable app commands.
      if (
        !isScreenSubmitShortcut(event) ||
        !(event.target instanceof HTMLElement) ||
        !shouldAllowComposerEnterSubmitTarget(event.target, composerRef.current) ||
        createDisabled ||
        composerRef.current?.hasAttribute('data-sparse-preset-editing')
      ) {
        return
      }
      event.preventDefault()
      void handleCreate()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [composerRef, createDisabled, handleCreate, nestedDialogOpen])

  const hasUnsavedDraft = hasComposerModalUnsavedDraft(cardProps, modalData, pickerDraft)
  const handleManageProjects = useManageProjectsSettingsAction(hasUnsavedDraft)
  const handleManageHosts = useManageHostsSettingsAction(hasUnsavedDraft)
  const composerExecutionHostId =
    observation.model.state === 'settled'
      ? observation.model.pickerContext?.executionHostId
      : launchWorkspace.executionHostId

  return (
    <>
      <DialogHeader className="gap-1">
        <DialogTitle className="text-base font-semibold">
          {isFolderWorkspaceTarget
            ? t(
                'auto.components.sidebar.FolderWorkspaceComposerDialog.title',
                'Create Folder Workspace'
              )
            : primaryActionLabel}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t(
            'components.newWorkspace.createDescription',
            'Choose the project and workspace name. Select an agent if you want to start one.'
          )}
        </DialogDescription>
      </DialogHeader>
      <NewWorkspaceComposerCard
        contextualTourSource={modalData.contextualTourSource}
        // Keep focus rings inside the scroll padding while aligning content edges to the dialog's 24px inset.
        contentClassName="-mx-2 flex-1 overflow-y-auto px-2 pb-1 scrollbar-sleek"
        composerRef={composerRef}
        onComposerNodeChange={onComposerNodeChange}
        nameInputRef={nameInputRef}
        quickAgent={quickAgent}
        agentPickerDraft={pickerDraft}
        {...agentPreferences}
        agentSetupDisabled={
          observation.model.state !== 'settled' ||
          !composerAgentSetupAvailable({
            executionHostId: composerExecutionHostId,
            hostCapabilities: observation.hostCapabilities,
            folderTarget: composerFolderTarget(isFolderWorkspaceTarget, launchWorkspace.kind),
            hostOnline: observation.hostOnline
          })
        }
        onQuickAgentChange={handleQuickAgentChange}
        {...cardProps}
        projectLocked={modalData.lockProject === true}
        // Chips list offered agents, keeping a pick whose chat is still being learned.
        detectedAgentIds={chipAgentIds}
        createDisabled={createDisabled}
        agentSurfaceRows={
          cardProps.agentRows
            ? {
                model: observation.model,
                selection: launchSelection,
                surface: quickAgentSurface,
                contextKey: observation.contextKey,
                onPick: handleQuickAgentChange
              }
            : undefined
        }
        primaryActionLabel={primaryActionLabel}
        onOpenAgentSettings={(invoker) => {
          agentSettingsInvoker.current = invoker
          setAgentSettingsOpen(true)
        }}
        onCreate={() => void handleCreate()}
        onAddProjectOverride={addProject.handleOpenAddProject}
        onAddProjectEntryRequest={addProject.handleOpenAddProjectEntryRequest}
        onNestedDialogOpenChange={addProject.handleNestedDialogOpenChange}
        onManageProjects={handleManageProjects}
        onManageHosts={handleManageHosts}
      />
      {agentSettingsMounted ? (
        <Suspense fallback={null}>
          <AgentSettingsDialog
            open={agentSettingsOpen}
            onOpenChange={setAgentSettingsOpen}
            hostTarget={structuredAgentSessionTargetForHost(composerExecutionHostId) ?? undefined}
            onCloseAutoFocus={(event) => {
              const invoker = agentSettingsInvoker.current
              agentSettingsInvoker.current = null
              restoreAgentSettingsInvoker(event, invoker)
            }}
          />
        </Suspense>
      ) : null}
      {addProject.addProjectMounted ? (
        <Suspense fallback={null}>
          <HostedAddRepoDialog hosted={addProject.addProjectController} />
        </Suspense>
      ) : null}
    </>
  )
}
