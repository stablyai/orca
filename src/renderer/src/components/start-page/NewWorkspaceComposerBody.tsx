import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import { StartPageComposer } from './StartPageComposer'
import { useNoProjectChoice } from './use-no-project-choice'
import { useStartPage, type StartPageTaskSource } from './use-start-page'
import {
  asksForNewWorkspace,
  hasComposerModalUnsavedDraft,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'
import { composerSnapshot } from '../new-workspace/composer/composer-snapshot'
import { useComposerSubmitShortcut } from '../new-workspace/composer/use-composer-submit-shortcut'
import { useCreateAfterEmojiShortcodes } from '../new-workspace/composer/use-create-after-emoji-shortcodes'
import { toast } from 'sonner'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  useManageHostsSettingsAction,
  useManageProjectsSettingsAction
} from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useAppStore } from '@/store/index'
import {
  AgentSettingsDialog,
  HostedAddRepoDialog
} from '../new-workspace/composer/composer-lazy-dialogs'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import NewWorkspaceComposerCard from '@/components/new-workspace/composer/NewWorkspaceComposerCard'
import { restoreAgentSettingsInvoker } from '@/components/agent/restore-agent-settings-invoker'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useComposerHostedAddProject } from '../new-workspace/project-selection/use-composer-hosted-add-project'
import { useComposerState } from '@/hooks/useComposerState'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import {
  composerAgentSetupAvailable,
  composerFolderTarget
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { getFolderWorkspacePrimaryActionLabel } from '@/lib/workspace/creation/folder/folder-workspace-source-selection'
import { useComposerQuickAgent } from '../new-workspace/composer/use-composer-quick-agent'

type ComposerBodyProps = {
  modalData: ComposerModalData
  onClose: (outcome: ComposerSubmitOutcome) => void
  isSubmissionCancelled: () => boolean
  /** The page still has the view: once it was left, what it sent goes on in the background. */
  isInFront?: () => boolean
  /** Draws the form as the start page: the frame decides where it goes. */
  renderPage?: (form: React.ReactNode) => React.ReactNode
  /** The start page's task box, given by the page so the dialog never loads it. */
  taskBox?: StartPageTaskSource
  onDraftChange?: (draft: StartPageDraft) => void
  /** Told whether a create still runs, which has to finish before the form can go. */
  onBusyChange?: (busy: boolean) => void
}

function useComposerLaunch(
  {
    modalData,
    renderPage,
    taskBox,
    onDraftChange,
    onBusyChange,
    onClose,
    isSubmissionCancelled,
    isInFront
  }: ComposerBodyProps,
  composer: ReturnType<typeof useComposerState>
) {
  const {
    cardProps,
    composerRef,
    submitQuick,
    createDisabled: formDisabled,
    parentBranchPrefill,
    prompt
  } = composer
  const [openedInProject] = useState(() =>
    Boolean(
      modalData.initialRepoId ||
      modalData.initialProjectGroupId ||
      modalData.initialWorkspaceTarget ||
      useAppStore.getState().activeWorktreeId
    )
  )
  const noProject = useNoProjectChoice({
    enabled: renderPage !== undefined && !modalData.lockProject,
    inProject: openedInProject && cardProps.projectOptions.length > 0,
    startsWorkspace: asksForNewWorkspace(modalData),
    resumed: modalData.resumed?.projectless
  })
  const agent = useComposerQuickAgent(
    cardProps,
    modalData,
    noProject.agentRows,
    noProject.blockedReason !== null
  )
  const {
    quickAgent,
    quickAgentPick,
    readAgentPick,
    pickerDraft,
    readPickerInputs,
    launchSelection
  } = agent
  const { resumed } = modalData
  const typed = hasComposerModalUnsavedDraft(
    cardProps,
    resumed ? { prefilledName: resumed.openedName } : modalData,
    pickerDraft
  )
  const snapshot = composerSnapshot(modalData, cardProps, parentBranchPrefill, {
    ...quickAgentPick,
    agent: quickAgent
  })
  const page = useStartPage({
    modalData,
    composer,
    taskBox,
    noProject,
    agent: quickAgent,
    readAgentPick,
    choice: launchSelection.choice,
    readPickerInputs,
    changed: typed,
    onDraftChange,
    onClose,
    isCancelled: isSubmissionCancelled,
    isInFront
  })
  const { startsThread, terminalCommand, readCreateOptions } = page
  const createDisabled =
    (startsThread ? page.startDisabled : formDisabled) ||
    (!page.talksToContact && !launchSelection.ready)

  const createNow = useCallback(async (): Promise<void> => {
    // A preset edit can start while Create waits for emoji shortcodes.
    if (createDisabled || composerRef.current?.hasAttribute('data-sparse-preset-editing')) {
      return
    }
    const createOptions = readCreateOptions()
    await submitQuick(quickAgent, {
      // Blank Terminal is the setup-only create: no agent, and no extra shell beside setup.
      setupOnly: quickAgent === null && !terminalCommand,
      ...(terminalCommand ? { terminalCommand } : {}),
      launchChoice: launchSelection.choice,
      ...createOptions,
      onLegacyPreparationFailure: (error) => {
        if (isSubmissionCancelled()) {
          return
        }
        const reopened = { ...snapshot, ...(prompt.value ? { initialPrompt: prompt.value } : {}) }
        toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
          action: {
            label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
            onClick: () => {
              if (createOptions?.onReopen()) {
                return
              }
              if (!isSubmissionCancelled() && useAppStore.getState().activeModal === 'none') {
                useAppStore.getState().openModal('new-workspace-composer', reopened)
              }
            }
          }
        })
      },
      ...readPickerInputs()
    })
  }, [
    prompt.value,
    composerRef,
    createDisabled,
    quickAgent,
    terminalCommand,
    launchSelection.choice,
    submitQuick,
    readPickerInputs,
    readCreateOptions,
    isSubmissionCancelled,
    snapshot
  ])
  const submission = useCreateAfterEmojiShortcodes(
    cardProps,
    createDisabled,
    startsThread ? page.start : createNow,
    modalData.prefilledNameShortcodes
  )
  const busy = cardProps.creating || page.handingOver || submission.waiting
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange])
  return { noProject, agent, typed, page, submission }
}

/** The create form, in its dialog or, with the Unified sidebar on, as the start page. */
export function NewWorkspaceComposerBody(props: ComposerBodyProps): React.JSX.Element {
  const { modalData, onClose, isSubmissionCancelled, isInFront, renderPage, taskBox } = props
  const t = useTranslate()
  const [preparingWorkspace, setPreparingWorkspace] = useState(!taskBox)
  const composer = useComposerState({
    preparingWorkspace,
    initialName: modalData.prefilledName ?? '',
    initialNote: modalData.recovery?.note ?? modalData.resumed?.choices?.note,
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
    initialChoices: modalData.resumed?.choices,
    keepsSetupChoice: taskBox !== undefined,
    onCreated: onClose,
    isSubmissionCancelled,
    isInFront,
    draftScopeKey: taskBox?.draftScopeKey,
    ...(modalData.telemetrySource ? { telemetrySource: modalData.telemetrySource } : {}),
    enableIssueAutomation: modalData.enableIssueAutomation === true
  })
  const { cardProps, composerRef, nameInputRef, selectAddedProjectRepo, selectAddedProjectGroup } =
    composer
  // Layer agent settings over the composer so edits retain the typed workspace/repo selection.
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false)
  const agentSettingsMounted = useLatchedOpen(agentSettingsOpen)
  const agentSettingsInvoker = useRef<HTMLButtonElement | null>(null)
  const { noProject, agent, typed, page, submission } = useComposerLaunch(props, composer)
  // Placement depends on the form. Re-render before committing any workspace effects.
  if (preparingWorkspace !== !page.startsThread) {
    setPreparingWorkspace(!page.startsThread)
  }
  const { createBlocked, handleCreate, pendingEmojiShortcodes } = submission
  const {
    observation,
    launchWorkspace,
    agentPreferences,
    quickAgent,
    chipAgentIds,
    pickerDraft,
    handleQuickAgentChange,
    agentSurfaceRows
  } = agent
  const addProject = useComposerHostedAddProject({
    nameInputRef,
    selectAddedProjectRepo: (repoId) => {
      noProject.choose(false)
      selectAddedProjectRepo(repoId)
    },
    selectAddedProjectGroup: (groupId) => {
      noProject.choose(false)
      return selectAddedProjectGroup(groupId)
    }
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
  const submitPage = useLatestHandler(() => {
    if (!page.submitTask()) {
      handleCreate()
    }
  })
  useComposerSubmitShortcut({
    composerRef,
    createBlocked,
    handleCreate: renderPage ? submitPage : handleCreate,
    nestedDialogOpen
  })

  // The start page stays mounted behind Settings, so nothing typed there is lost.
  const hasUnsavedDraft = !renderPage && typed
  const handleManageProjects = useManageProjectsSettingsAction(hasUnsavedDraft)
  const handleManageHosts = useManageHostsSettingsAction(hasUnsavedDraft)
  const composerExecutionHostId =
    observation.model.state === 'settled'
      ? observation.model.pickerContext?.executionHostId
      : launchWorkspace.executionHostId

  const form = (
    <>
      {renderPage ? null : (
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
      )}
      <NewWorkspaceComposerCard
        contextualTourSource={modalData.contextualTourSource}
        // Keep focus rings inside the scroll padding while aligning content edges to the dialog's 24px inset.
        contentClassName="-mx-2 flex-1 overflow-y-auto px-2 pb-1 scrollbar-sleek"
        composerRef={composerRef}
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
        startPage={page.composerProps && { ...page.composerProps, Composer: StartPageComposer }}
        onProjectChange={renderPage ? page.onProjectChange : cardProps.onProjectChange}
        pendingEmojiShortcodes={pendingEmojiShortcodes}
        projectLocked={modalData.lockProject === true}
        // Chips list offered agents, keeping a pick whose chat is still being learned.
        detectedAgentIds={chipAgentIds}
        createDisabled={createBlocked}
        agentSurfaceRows={agentSurfaceRows}
        primaryActionLabel={primaryActionLabel}
        onOpenAgentSettings={(invoker) => {
          agentSettingsInvoker.current = invoker
          setAgentSettingsOpen(true)
        }}
        onCreate={handleCreate}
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
  return <>{renderPage ? renderPage(form) : form}</>
}
