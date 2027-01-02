import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { sameNativeChatComposerDraftContent } from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import { StartPageComposer } from './StartPageComposer'
import { useNoProjectChoice } from './use-no-project-choice'
import { useStartPageHostUpdate } from './use-start-page-host-update'
import { useStartPage, type StartPageTaskSource } from './use-start-page'
import {
  asksForNewWorkspace,
  hasComposerModalUnsavedDraft,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'
import { useComposerSubmitShortcut } from '../new-workspace/composer/use-composer-submit-shortcut'
import { useCreateAfterEmojiShortcodes } from '../new-workspace/composer/use-create-after-emoji-shortcodes'
import { toast } from 'sonner'
import {
  formatWorkspaceCreateError,
  getWorkspaceCreateErrorToastMessage
} from '@/lib/workspace/creation/workspace-create-error-format'
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  useManageHostsSettingsAction,
  useManageProjectsSettingsAction
} from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import {
  AgentSettingsDialog,
  ComposerAddProjectDialog
} from '../new-workspace/composer/composer-lazy-dialogs'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import NewWorkspaceComposerCard from '@/components/new-workspace/composer/NewWorkspaceComposerCard'
import { restoreAgentSettingsInvoker } from '@/components/agent/settings-dialog/restore-agent-settings-invoker'
import { useLatchedOpen } from '@/hooks/use-latched-open'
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
import { ComposerHandToBotPicker } from '@/components/new-workspace/composer/ComposerHandToBotPicker'
import type { HandToBotPick } from '@/lib/workspace/creation/hand-over-created-worktree'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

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
  /** Told whether closing the dialog would lose something the user entered. */
  onUnsavedDraftChange?: (hasUnsavedDraft: boolean) => void
}

function hasRequestedProject(data: ComposerModalData): boolean {
  return Boolean(data.initialRepoId || data.initialProjectGroupId || data.initialWorkspaceTarget)
}

function isGenericStartPage(data: ComposerModalData): boolean {
  return !(
    data.lockProject ||
    data.initialRepoId ||
    data.initialProjectGroupId ||
    data.initialWorkspaceTarget ||
    data.taskSourceContext ||
    data.resumed ||
    data.directSetup ||
    (asksForNewWorkspace(data) && !data.reopenAnyDraft)
  )
}

function useComposerLaunch(
  {
    modalData,
    renderPage,
    taskBox,
    onDraftChange,
    onBusyChange,
    onUnsavedDraftChange,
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
    prompt,
    nameInputRef,
    selectAddedProjectRepo,
    selectAddedProjectGroup
  } = composer
  const [openedInWorkspace] = useState(() => Boolean(useAppStore.getState().activeWorktreeId))
  const [handToBot, setHandToBot] = useState<HandToBotPick | null>(null)
  const requestedProject = hasRequestedProject(modalData)
  // A bare request for a new workspace needs no project either; one without gets its own folder.
  const defaultToChat =
    isGenericStartPage({ ...modalData, startsWorkspace: undefined }) &&
    composer.projectChips?.ranked.length === 0
  const startInChat = isGenericStartPage(modalData) && modalData.startInChat === true
  const noProject = useNoProjectChoice({
    onStartPage: renderPage !== undefined && !modalData.lockProject,
    // An environment made on create is not a host yet, so its agents stay unknown.
    lacksProject:
      !modalData.lockProject &&
      !cardProps.selectedProjectId &&
      !cardProps.selectedEphemeralVmRecipeId,
    hosts: composer.hosts,
    onChooseWorkspaceHost: composer.waitForProjectChoice,
    // A page opened for a project waits for it, even when its host is the last one to load.
    inProject:
      (requestedProject && !modalData.resumed) ||
      ((requestedProject || openedInWorkspace) && cardProps.projectOptions.length > 0),
    startsWorkspace: asksForNewWorkspace(modalData),
    resumed: modalData.resumed,
    defaultToChat,
    startInChat
  })
  const agent = useComposerQuickAgent(cardProps, modalData, noProject)
  const botsEnabled = useBotsEnabled()
  const listedBots = useBots(botsEnabled)
  const handToBotHostId =
    agent.observation.model.state === 'settled'
      ? agent.observation.model.pickerContext?.executionHostId
      : agent.launchWorkspace.executionHostId
  // Why: the stored pick can outlive its bot or target host; only an eligible pick is submitted.
  const eligibleHandToBot = useMemo(() => {
    if (!handToBot || !botsEnabled) {
      return null
    }
    return listedBots.some(
      (bot) =>
        bot.id === handToBot.botId &&
        bot.hostId === handToBot.hostId &&
        (bot.hostId === LOCAL_EXECUTION_HOST_ID ||
          (handToBotHostId != null && bot.hostId === handToBotHostId))
    )
      ? handToBot
      : null
  }, [handToBot, botsEnabled, listedBots, handToBotHostId])
  useEffect(() => {
    if (handToBot && !eligibleHandToBot) {
      setHandToBot(null)
    }
  }, [handToBot, eligibleHandToBot])
  const {
    quickAgent,
    readAgentPick,
    pickerDraft,
    readPickerInputs,
    rememberPick,
    launchSelection
  } = agent
  const hostUpdate = useStartPageHostUpdate({
    enabled: renderPage !== undefined,
    hostId: noProject.selected
      ? noProject.hostId
      : cardProps.selectedEphemeralVmRecipeId
        ? null
        : cardProps.selectedRepoExecutionHostId,
    agent: quickAgent,
    wantsChat: launchSelection.wantsChat === true,
    hostCapabilities: agent.observation.hostCapabilities
  })
  const { resumed } = modalData
  const typed = hasComposerModalUnsavedDraft(
    cardProps,
    resumed ? { prefilledName: resumed.openedName } : modalData,
    pickerDraft
  )
  const page = useStartPage({
    modalData,
    composer,
    taskBox,
    noProject,
    // Only the main window opens a chat without a project; New workspace keeps to agents.
    opensChat:
      noProject.defaultChatHost !== null &&
      (startInChat || (defaultToChat && !asksForNewWorkspace(modalData))),
    hostUpdate,
    agent: quickAgent,
    readAgentPick,
    choice: launchSelection.choice,
    readPickerInputs,
    // A linked item or a stopped create is worth finding again under the name it came with.
    changed: typed || cardProps.smartNameSelection !== null || composer.hasStoppedForSetup,
    onDraftChange,
    onClose,
    isCancelled: isSubmissionCancelled,
    isInFront
  })
  const { startsThread, terminalCommand, readCreateOptions, readResume } = page
  const addProject = useComposerHostedAddProject({
    nameInputRef,
    selectAddedProjectRepo: useLatestHandler((repoId, hostId) => {
      noProject.choose(false)
      selectAddedProjectRepo(repoId, hostId)
    }),
    selectAddedProjectGroup: useLatestHandler((groupId) => {
      noProject.choose(false)
      return selectAddedProjectGroup(groupId)
    })
  })
  const [folder, setFolder] = useState<Record<string, unknown> | null>(null)
  const addingProject = addProject.addProjectOpen || folder !== null
  const createDisabled =
    page.composerProps?.botMentionBlocked === true ||
    (startsThread ? page.startDisabled : formDisabled) ||
    (!page.talksToContact &&
      (!launchSelection.ready || hostUpdate?.need === 'start' || hostUpdate?.running === true)) ||
    addingProject

  const createNow = useCallback(async (): Promise<void> => {
    // A preset edit can start while Create waits for emoji shortcodes.
    if (createDisabled || composerRef.current?.hasAttribute('data-sparse-preset-editing')) {
      return
    }
    const createOptions = readCreateOptions()
    const resume = readResume()
    const openForm = (): void => {
      appStoreActions.openModal('new-workspace-composer', {
        ...resume,
        resumed: resume.resumed && {
          ...resume.resumed,
          agentWasInUse: resume.resumed.agent?.agent === quickAgent,
          // A start page keeps Run, but the script or policy may have changed since.
          ...(resume.resumed.choices?.setupDecision === 'run'
            ? { choices: { ...resume.resumed.choices, setupDecision: undefined } }
            : {})
        },
        reopened: true,
        startsWorkspace: true,
        ...(prompt.value ? { initialPrompt: prompt.value } : {})
      })
    }
    await submitQuick(quickAgent, {
      // Blank Terminal is the setup-only create: no agent, and no extra shell beside setup.
      setupOnly: quickAgent === null && !terminalCommand,
      ...(terminalCommand ? { terminalCommand } : {}),
      launchChoice: launchSelection.choice,
      preferChat: launchSelection.wantsChat,
      handToBot: eligibleHandToBot ?? undefined,
      ...createOptions,
      openForm,
      onLegacyPreparationFailure: (error) => {
        if (isSubmissionCancelled()) {
          return
        }
        toast.error(getWorkspaceCreateErrorToastMessage(formatWorkspaceCreateError(error)), {
          action: {
            label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
            onClick: () => {
              if (createOptions?.onReopen()) {
                return
              }
              if (!isSubmissionCancelled() && useAppStore.getState().activeModal === 'none') {
                openForm()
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
    launchSelection.wantsChat,
    eligibleHandToBot,
    submitQuick,
    readPickerInputs,
    readCreateOptions,
    isSubmissionCancelled,
    readResume
  ])
  const start = startsThread ? page.start : createNow
  const submission = useCreateAfterEmojiShortcodes(
    cardProps,
    createDisabled,
    useCallback(async () => {
      if (!createDisabled && !page.talksToContact) {
        rememberPick(page.chatModel)
      }
      await start()
    }, [createDisabled, page.chatModel, page.talksToContact, rememberPick, start]),
    modalData.prefilledNameShortcodes,
    () => {
      const sent = taskBox?.submitted?.current
      return (
        (quickAgent === null && !page.talksToContact) ||
        !taskBox ||
        !sent ||
        sameNativeChatComposerDraftContent(sent, readNativeChatComposerDraft(taskBox.draftScopeKey))
      )
    }
  )
  const busy = cardProps.creating || page.handingOver || submission.waiting
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange])
  // After "Create more" the form is empty, though it differs from what the dialog opened with.
  const losesDraft = typed && hasComposerModalUnsavedDraft(cardProps, {}, pickerDraft)
  useEffect(() => onUnsavedDraftChange?.(losesDraft), [losesDraft, onUnsavedDraftChange])
  return {
    agent,
    typed,
    page,
    submission,
    addProject,
    addingProject,
    folder,
    setFolder,
    handToBot: eligibleHandToBot,
    setHandToBot,
    runOn: noProject.runOn
  }
}

/** The create form, in its dialog or, with the Unified sidebar on, as the start page. */
export function NewWorkspaceComposerBody(props: ComposerBodyProps): React.JSX.Element {
  const { modalData, onClose, isSubmissionCancelled, isInFront, renderPage, taskBox } = props
  const t = useTranslate()
  const [preparingWorkspace, setPreparingWorkspace] = useState(!taskBox)
  const composer = useComposerState({
    preferRecentProject: renderPage !== undefined && isGenericStartPage(modalData),
    preparingWorkspace,
    awaitingProjectChoice: Boolean(
      modalData.resumed?.projectlessHostId &&
      !modalData.resumed.projectless &&
      !modalData.lockProject &&
      !hasRequestedProject(modalData)
    ),
    initialName: modalData.prefilledName ?? '',
    initialNote: modalData.resumed?.choices?.note,
    initialNoteIsAuto: modalData.resumed?.choices?.autoNote,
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
  const { cardProps, composerRef, nameInputRef } = composer
  // Layer agent settings over the composer so edits retain the typed workspace/repo selection.
  const [agentSettingsOpen, setAgentSettingsOpen] = useState(false)
  const agentSettingsMounted = useLatchedOpen(agentSettingsOpen)
  const agentSettingsInvoker = useRef<HTMLButtonElement | null>(null)
  const {
    agent,
    typed,
    page,
    submission,
    addProject,
    addingProject,
    folder,
    setFolder,
    handToBot,
    setHandToBot,
    runOn
  } = useComposerLaunch(props, composer)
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
  const replacePendingAdd =
    <T extends unknown[]>(select: (...args: T) => void) =>
    (...args: T) => {
      addProject.addProjectController.onOpenChange(false)
      setFolder(null)
      select(...args)
    }
  const isFolderWorkspaceTarget =
    !page.composerProps?.noProject?.selected &&
    cardProps.projectOptions.find((option) => option.id === cardProps.selectedProjectId)?.kind ===
      'project-group'
  useEffect(() => {
    if (renderPage || page.composerProps?.noProject?.selected || isFolderWorkspaceTarget) {
      setHandToBot(null)
    }
  }, [renderPage, page.composerProps?.noProject?.selected, isFolderWorkspaceTarget, setHandToBot])
  const primaryActionLabel = isFolderWorkspaceTarget
    ? getFolderWorkspacePrimaryActionLabel(t)
    : cardProps.selectedRepoIsGit
      ? t('auto.components.NewWorkspaceComposerModal.createWorktree', 'Create worktree')
      : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')

  // Let Radix own Escape for the topmost layer. This dialog auto-focuses input, so page-style blur-first handling swallowed its first Escape.
  const nestedDialogOpen = agentSettingsOpen || addingProject || addProject.nestedDialogCount > 0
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
  const hasUnsavedDraft = !renderPage && (typed || cardProps.smartNameSelection !== null)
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
        startPage={
          page.composerProps && {
            ...page.composerProps,
            projectChips: composer.projectChips,
            quickOpen: page.composerProps.quickOpen && {
              ...page.composerProps.quickOpen,
              disabled: addingProject || submission.waiting
            },
            Composer: StartPageComposer
          }
        }
        onRepoChange={replacePendingAdd(cardProps.onRepoChange)}
        onProjectChange={replacePendingAdd(page.onProjectChange)}
        onProjectHostSetupChange={replacePendingAdd(cardProps.onProjectHostSetupChange)}
        noProjectRunOn={runOn && { ...runOn, onChange: replacePendingAdd(runOn.onChange) }}
        onEphemeralVmRecipeChange={replacePendingAdd(cardProps.onEphemeralVmRecipeChange)}
        pendingEmojiShortcodes={pendingEmojiShortcodes}
        projectLocked={modalData.lockProject === true}
        // Chips list offered agents, keeping a pick whose chat is still being learned.
        detectedAgentIds={chipAgentIds}
        createDisabled={createBlocked}
        agentSurfaceRows={agentSurfaceRows}
        primaryActionLabel={primaryActionLabel}
        handToBotPicker={
          renderPage ||
          page.composerProps?.noProject?.selected ||
          isFolderWorkspaceTarget ? undefined : (
            <ComposerHandToBotPicker
              value={handToBot}
              onChange={setHandToBot}
              targetHostId={composerExecutionHostId}
            />
          )
        }
        onOpenAgentSettings={(invoker) => {
          agentSettingsInvoker.current = invoker
          setAgentSettingsOpen(true)
        }}
        onCreate={handleCreate}
        onAddProjectOverride={replacePendingAdd(addProject.handleOpenAddProject)}
        onAddProjectEntryRequest={replacePendingAdd(addProject.handleOpenAddProjectEntryRequest)}
        onNestedDialogOpenChange={replacePendingAdd(addProject.handleNestedDialogOpenChange)}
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
          <ComposerAddProjectDialog
            key={addProject.addProjectController.entryRequest?.id}
            hosted={addProject.addProjectController}
            folder={folder}
            onFolderChange={setFolder}
          />
        </Suspense>
      ) : null}
    </>
  )
  return <>{renderPage ? renderPage(form) : form}</>
}
