import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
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
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import React, { Suspense, useCallback, useRef, useState } from 'react'
import {
  useManageHostsSettingsAction,
  useManageProjectsSettingsAction
} from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useAppStore } from '@/store/index'
import {
  AgentSettingsDialog,
  DirectWorkItemSetupDialog,
  HostedAddRepoDialog
} from './composer-lazy-dialogs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import NewWorkspaceComposerCard from '@/components/new-workspace/composer/NewWorkspaceComposerCard'
import { restoreAgentSettingsInvoker } from '@/components/agent/restore-agent-settings-invoker'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useComposerHostedAddProject } from '../project-selection/use-composer-hosted-add-project'
import { useComposerState } from '@/hooks/useComposerState'
import {
  composerAgentSetupAvailable,
  composerFolderTarget,
  quickWorkspacePickerInputs
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useComposerQuickAgent } from '../use-composer-quick-agent'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getWorkspaceComposerInitialFocusTarget } from '@/lib/workspace/creation/workspace-composer-initial-focus'
import '@/components/sidebar/workspace-creation/folder/folder-workspace-source-repos'
import { getFolderWorkspacePrimaryActionLabel } from '@/components/sidebar/workspace-creation/folder/folder-workspace-source-selection'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { useComposerSubmitShortcut } from './use-composer-submit-shortcut'
import { useComposerCloudStart } from '../run-on/use-composer-cloud-start'
import { useComposerOpenData } from './use-composer-open-data'
import {
  ORCA_CLOUD_PICKER_HOST,
  orcaCloudAgentSelection
} from '@/lib/orca-cloud/orca-cloud-agent-picker'
import { HiddenComposer, useCloudAutoStartReveal } from '../composer-cloud-auto-start'
import { appStoreActions } from '@/store/actions'

export default function NewWorkspaceComposerModal(): React.JSX.Element | null {
  const modalData = useComposerOpenData()

  if (!modalData) {
    return null
  }
  if (modalData.directSetup) {
    return (
      <Suspense fallback={null}>
        <DirectWorkItemSetupDialog key={modalData.directSetup.id} request={modalData.directSetup} />
      </Suspense>
    )
  }

  return <ComposerModalBody modalData={modalData} onClose={appStoreActions.closeModal} />
}

function ComposerModalBody({
  modalData,
  onClose
}: {
  modalData: ComposerModalData
  onClose: () => void
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  const submitCancelledRef = useRef(false)
  const handleDismiss = useCallback(() => {
    submitCancelledRef.current = true
    onClose()
  }, [onClose])
  const isSubmissionCancelled = useCallback(() => submitCancelledRef.current, [])
  const visibleModalData = useCloudAutoStartReveal(modalData)
  const body = (
    <QuickTabBody
      modalData={visibleModalData ?? modalData}
      onClose={onClose}
      isSubmissionCancelled={isSubmissionCancelled}
      active
    />
  )
  if (!visibleModalData) {
    return <HiddenComposer>{body}</HiddenComposer>
  }

  return (
    <Dialog open onOpenChange={(open) => !open && handleDismiss()}>
      <DialogContent
        ref={dialogRef}
        className="flex max-h-[min(85vh,720px)] flex-col overflow-hidden sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          if (dismissVisibleSparsePresetEditor(dialogRef.current)) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          // Override Radix’s first-tabbable close button with the name/source field for immediate typing.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          getWorkspaceComposerInitialFocusTarget(content)?.focus({ preventScroll: true })
        }}
      >
        {body}
      </DialogContent>
    </Dialog>
  )
}

function QuickTabBody({
  modalData,
  onClose,
  isSubmissionCancelled,
  active
}: {
  modalData: ComposerModalData
  onClose: () => void
  isSubmissionCancelled: () => boolean
  active: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const recordCreatedRef = useRef<(() => void) | null>(null)
  // Stable, like onClose was: composer state keys effects on it. Only a start that happened
  // becomes the project's remembered Run on target.
  const onCreated = useCallback(() => {
    recordCreatedRef.current?.()
    onClose()
  }, [onClose])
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
    persistDraft: false,
    onCreated,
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
  const observation = useAgentMenuObservation(
    cardProps.agentRows?.target ?? null,
    active && Boolean(cardProps.agentRows),
    cardProps.agentRows?.detectionTarget
  )
  // The rows' host list governs picks; until a paired server states it, the hook preselects by
  // this client's list.
  // The card's agent rows hide what's turned off, inherited from this client until the host says.
  const disabled = observation.preferencesInherited
    ? settings?.disabledTuiAgents
    : observation.preferences.disabledTuiAgents
  const {
    orcaCloud,
    orcaCloudModel,
    launchWorkspace,
    quickAgent,
    chipAgentIds,
    agentNotice,
    statusLabels
  } = useComposerQuickAgent(cardProps, settings, quickAgentOverride, setQuickAgentOverride, {
    disabledTuiAgents: observation.preferences.disabledTuiAgents,
    inherited: observation.preferencesInherited
  })
  // Why keyed by agent: a pick repaired to another agent must not carry the old one's surface.
  const [quickAgentPick, setQuickAgentPick] = useState<
    Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
  >(modalData.recovery ?? { agent: null })
  // A setup picked for Orca Cloud stays with Orca Cloud: switching Run on drops it, like any host.
  const pickerContextKey = orcaCloud ? ORCA_CLOUD_PICKER_HOST : observation.contextKey
  const pickerDraft =
    quickAgentPick.agent === quickAgent && quickAgentPick.contextKey === pickerContextKey
      ? quickAgentPick.draft
      : undefined
  const quickAgentSurface = quickAgentPick.agent === quickAgent ? quickAgentPick.surface : undefined
  const launchSelection = orcaCloud
    ? orcaCloudAgentSelection(quickAgent, quickAgentSurface, settings)
    : observation.selectionFor(quickAgent, quickAgentSurface)
  const agentMenuModel = orcaCloudModel ?? (cardProps.agentRows ? observation.model : null)
  const createDisabled = formDisabled || !launchSelection.ready

  const handleQuickAgentChange = useCallback(
    (
      agent: TuiAgent | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      setQuickAgentOverride(agent)
      setQuickAgentPick({ agent, surface, draft, entry, contextKey: pickerContextKey })
    },
    [pickerContextKey]
  )

  const handleCreate = useCallback(async (): Promise<void> => {
    if (createDisabled) {
      return
    }
    await submitQuick(quickAgent, {
      // Blank Terminal is the setup-only create: no agent, and no extra shell beside setup.
      setupOnly: quickAgent === null,
      ...(quickAgent === null ? {} : { launchChoice: launchSelection.choice }),
      onLegacyPreparationFailure: (error) => {
        if (isSubmissionCancelled()) {
          return
        }
        const snapshot = {
          ...modalData,
          prefilledName: cardProps.name,
          initialRepoId: cardProps.repoId,
          initialBaseBranch: cardProps.baseBranch,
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
  const { cloudStart, primaryCreateDisabled, onPrimary } = useComposerCloudStart({
    active,
    modalData,
    cardProps,
    quickAgent,
    launchChoice: launchSelection.choice,
    pickerDraft,
    handleCreate,
    createDisabled,
    quickAgentPick,
    recordCreatedRef,
    onClose
  })
  const addProject = useComposerHostedAddProject({
    nameInputRef,
    selectAddedProjectRepo,
    selectAddedProjectGroup
  })
  const isFolderWorkspaceTarget =
    cardProps.projectOptions.find((option) => option.id === cardProps.selectedProjectId)?.kind ===
    'project-group'
  // Run on never changes the button, and it matches the title for every target.
  const primaryActionLabel = isFolderWorkspaceTarget
    ? getFolderWorkspacePrimaryActionLabel(t)
    : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')

  // Let Radix own Escape for the topmost layer. This dialog auto-focuses input, so page-style blur-first handling swallowed its first Escape.
  const nestedDialogOpen =
    agentSettingsOpen || addProject.addProjectOpen || addProject.nestedDialogCount > 0
  useComposerSubmitShortcut({
    active,
    nestedDialogOpen,
    composerRef,
    disabled: primaryCreateDisabled,
    onSubmit: onPrimary
  })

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
          {/* One title for every project type and target; only the button names the result. */}
          {t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')}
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
        disabledTuiAgents={disabled}
        agentSetupDisabled={
          // Orca Cloud sets up from the built-in catalog; its VM does not exist yet.
          !orcaCloud &&
          (observation.model.state !== 'settled' ||
            !composerAgentSetupAvailable({
              executionHostId: composerExecutionHostId,
              hostCapabilities: observation.hostCapabilities,
              folderTarget: composerFolderTarget(isFolderWorkspaceTarget, launchWorkspace.kind),
              hostOnline: observation.hostOnline
            }))
        }
        onQuickAgentChange={handleQuickAgentChange}
        {...cardProps}
        // Chips list offered agents, keeping a pick whose chat is still being learned.
        detectedAgentIds={chipAgentIds}
        createDisabled={primaryCreateDisabled}
        cloudStart={cloudStart.view}
        agentNotice={agentNotice}
        agentSurfaceRows={
          agentMenuModel
            ? {
                model: agentMenuModel,
                selection: launchSelection,
                surface: quickAgentSurface,
                contextKey: observation.contextKey,
                onPick: handleQuickAgentChange,
                statusLabels
              }
            : undefined
        }
        primaryActionLabel={primaryActionLabel}
        onOpenAgentSettings={(invoker) => {
          agentSettingsInvoker.current = invoker
          setAgentSettingsOpen(true)
        }}
        onCreate={onPrimary}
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
