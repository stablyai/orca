import { useCallback, useMemo, useState } from 'react'
import type { UseComposerStateResult } from '@/hooks/useComposerState'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { promptWithImagePaths } from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftImage
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Worktree } from '#shared/worktree/types'
import {
  asksForNewWorkspace,
  isReopenedCreate,
  type ComposerAgentPick,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  StartPageComposerProps,
  StartPageSourceMenuState
} from '@/lib/workspace/creation/start-page-composer-props'
import { linkedPromptSource, sourceTokenIndex } from '@/lib/workspace/creation/linked-prompt-source'
import { reopenStartPage } from './start-page-drafts'
import { startPageShowsHost } from './start-page-host-shown'
import { startPageResume, withFilled } from './start-page-resume'
import { startPageTaskTitle } from './start-page-title'
import { StartPagePlacementChip } from './StartPagePlacementChip'
import { useMemberBranches } from './use-member-branches'
import type { NoProjectChoice } from './use-no-project-choice'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'
import { useStartPageContacts } from './use-start-page-contacts'
import { useStartPageDraftReport } from './use-start-page-draft-report'
import { type StartPagePlacementArgs, useStartPagePlacement } from './use-start-page-placement'
import { useStartPageChat } from './use-start-page-chat'
import { useStartPageTask, useStartPageTaskFact } from './use-start-page-task'

const NO_IMAGES: readonly NativeChatComposerDraftImage[] = []
const NO_WORKSPACES: readonly Worktree[] = []

export type StartPageTaskSource = {
  submitted?: React.RefObject<NativeChatComposerDraft | null>
  draftScopeKey: string
  threadListOnly: boolean
  render: StartPageComposerProps['task']['render']
}

type StartPageArgs = {
  modalData: ComposerModalData
  composer: Pick<
    UseComposerStateResult,
    | 'cardProps'
    | 'prompt'
    | 'snapshotSource'
    | 'readFilled'
    | 'pendingProjectGroupId'
    | 'awaitingProjectChoice'
    | 'isRestoredTarget'
    | 'isTargetMissing'
  >
  taskBox: StartPageTaskSource | undefined
  noProject: NoProjectChoice
  /** Opened as a chat without a project, by nobody's draft. */
  opensChat: boolean
  hostUpdate: StartPageHostUpdate | null
  agent: TuiAgent | null
  readAgentPick: () => ComposerAgentPick | undefined
  choice: AgentLaunchChoice | undefined
  readPickerInputs: StartPagePlacementArgs['readPickerInputs']
  /** The user changed something the opener did not bring. */
  changed: boolean
  onDraftChange: ((draft: StartPageDraft) => void) | undefined
  onClose: StartPagePlacementArgs['onClose']
  isCancelled: () => boolean
  isInFront: StartPagePlacementArgs['isInFront']
}

function keepSubmitted(
  { submitted: kept }: NonNullable<StartPageArgs['taskBox']>,
  submitted: NativeChatComposerDraft | null
): void {
  if (kept) {
    kept.current = submitted
  }
}

function useStartPageInputs({
  modalData,
  composer: { cardProps, prompt, pendingProjectGroupId },
  taskBox,
  noProject,
  opensChat,
  agent,
  choice,
  readPickerInputs,
  onClose,
  isCancelled,
  isInFront
}: StartPageArgs) {
  const draftScopeKey = taskBox?.draftScopeKey ?? null
  const { box, hasTask } = useStartPageTask(draftScopeKey, modalData.initialPrompt)
  const [command, setCommand] = useState(modalData.resumed?.command ?? '')
  const [promptImages, setPromptImages] = useState(NO_IMAGES)
  const [sourceMenu, setSourceMenu] = useState<StartPageSourceMenuState | null>(null)
  const [uploading, setUploading] = useState(false)
  // Out of sight, the box cannot show it.
  const onUploadFailed = useCallback(() => {
    if (isInFront?.() === false) {
      onClose('unsent')
    }
  }, [isInFront, onClose])
  const hasName = cardProps.name.trim() !== '' || cardProps.smartNameSelection !== null
  // Clearing the name keeps its row, which still has the cursor.
  const [nameOpen, setNameOpen] = useState(hasName)
  // A name typed in the options waits for them to close: its row would move them mid-word.
  if (hasName && !nameOpen && !cardProps.advancedOpen) {
    setNameOpen(true)
  }
  const project = cardProps.projectOptions.find(({ id }) => id === cardProps.selectedProjectId)
  const projectGroupId =
    project?.kind === 'project-group' ? project.projectGroupId : pendingProjectGroupId
  const { smartNameSelection, linkedWorkItem } = cardProps
  const contacts = useStartPageContacts({
    enabled: taskBox !== undefined && !modalData.lockProject && smartNameSelection === null,
    resumed: modalData.resumed?.contact,
    opensChat,
    hasTask,
    onClose,
    isCancelled,
    isInFront
  })
  // A project group's create cannot pass a plain terminal command, and offers no existing workspaces.
  const showsCommand = noProject.selected || contacts.picked !== null || !projectGroupId
  const terminalCommand = agent === null && showsCommand ? command.trim() : ''
  // A contact hides Run on. Leave its saved chat host and pairing out of quick tabs.
  const useChatHost = contacts.picked === null && noProject.active
  const placement = useStartPagePlacement({
    enabled: taskBox !== undefined,
    projectless: noProject.selected,
    projectlessHostId: useChatHost ? noProject.threadHostId : null,
    projectlessPairing:
      useChatHost && noProject.threadHostId === noProject.draftHostId
        ? noProject.projectlessPairing
        : undefined,
    cardProps,
    startsWorkspace: asksForNewWorkspace(modalData),
    started: hasTask || terminalCommand !== '',
    resumedPlaces: modalData.resumed?.places,
    prompt: prompt.value,
    promptImages,
    terminalCommand,
    agent,
    choice,
    readPickerInputs,
    onClose,
    isCancelled,
    isInFront
  })
  const startsThread = placement.startsThread || contacts.picked !== null
  const linked = useMemo(
    () => linkedPromptSource(smartNameSelection, linkedWorkItem),
    [smartNameSelection, linkedWorkItem]
  )
  const namesLinked = useStartPageTaskFact(
    linked && draftScopeKey,
    ({ text }) => linked !== null && sourceTokenIndex(text, linked.token) !== -1
  )
  const inTask = !startsThread && agent !== null && namesLinked ? linked : null
  const sourceWorktreeId = noProject.selected ? undefined : placement.sourceWorktreeId
  const chat = useStartPageChat({
    scope: contacts.picked ? undefined : taskBox?.draftScopeKey,
    agent,
    choice,
    readPickerInputs,
    worktreeId: sourceWorktreeId,
    repoPath: noProject.selected || projectGroupId ? undefined : cardProps.selectedRepo?.path
  })
  const projectless = noProject.selected
  const takesImages = contacts.picked ? contacts.takesImages : chat.takesImages
  return {
    box,
    hasTask,
    command,
    setCommand,
    promptImages,
    setPromptImages,
    sourceMenu,
    setSourceMenu,
    uploading,
    setUploading,
    onUploadFailed,
    inTask,
    written: hasTask || hasName || terminalCommand !== '',
    nameOpen,
    setNameOpen,
    terminalCommand,
    placement,
    contacts,
    startsThread,
    sourceWorktreeId,
    chat,
    projectless,
    projectGroupId,
    takesImages
  }
}

function usePageDraft(
  {
    modalData,
    composer: { cardProps, snapshotSource, readFilled, awaitingProjectChoice, ...targetState },
    taskBox,
    noProject,
    agent,
    readAgentPick,
    changed,
    onDraftChange
  }: StartPageArgs,
  {
    hasTask,
    command,
    placement,
    contacts,
    startsThread,
    projectless,
    projectGroupId
  }: ReturnType<typeof useStartPageInputs>,
  t: ReturnType<typeof useTranslate>
) {
  const reopened = isReopenedCreate(modalData)
  const details =
    changed || reopened ? [cardProps.name, cardProps.note, cardProps.branchNameOverride ?? ''] : []
  // A create that failed is worth keeping without a word typed.
  const untitled =
    reopened || hasTask
      ? taskBox?.threadListOnly
        ? t('threads.newChat', 'New chat')
        : startsThread
          ? t('threads.new', 'New thread')
          : t('startPage.newWorkspace', 'New workspace')
      : ''
  const members = useMemberBranches(
    taskBox?.draftScopeKey ?? null,
    JSON.stringify([
      cardProps.selectedProjectId ?? cardProps.selectedRepoProjectId,
      cardProps.repoId,
      cardProps.selectedRepoExecutionHostId,
      // A draft's recipe counts before it is listed, or its arrival would drop the draft's picks.
      snapshotSource.ephemeralVmRecipeId
    ]),
    cardProps.selectedRepoProjectId,
    cardProps.repoId,
    modalData.resumed?.members,
    targetState,
    !cardProps.selectedRepoIsGit
  )
  const readResume = (): ComposerModalData =>
    startPageResume({
      modalData,
      cardProps,
      form: snapshotSource,
      projectGroupId,
      awaitingProjectChoice,
      resumed: {
        places: placement.places,
        command,
        projectless,
        ...(noProject.draftHostId ? { projectlessHostId: noProject.draftHostId } : {}),
        projectlessPairing: noProject.projectlessPairing,
        ...(contacts.picked ? { contact: contacts.picked } : {}),
        agent: readAgentPick(),
        members
      }
    })
  useStartPageDraftReport({
    draftScopeKey: taskBox?.draftScopeKey ?? null,
    onDraftChange,
    readTitle: (task) =>
      [startPageTaskTitle(task, t), startsThread || !projectGroupId ? command : '', ...details]
        .map((text) => text.trim())
        .find(Boolean) ?? untitled,
    readResume,
    repoId:
      projectless || contacts.picked || awaitingProjectChoice
        ? null
        : cardProps.repoId || modalData.initialRepoId || null,
    projectGroupId: projectless || contacts.picked ? null : projectGroupId,
    startsTerminal: agent === null && !contacts.picked,
    restored: modalData.resumed !== undefined,
    readFilled
  })

  return { projectGroupId, readResume: () => withFilled(readResume(), readFilled()) }
}

function quickOpenProps(
  { noProject, composer: { cardProps } }: StartPageArgs,
  hasContact: boolean,
  open: ReturnType<typeof useStartPagePlacement>['openQuickTab']
): StartPageComposerProps['quickOpen'] {
  if (!noProject.offered) {
    return undefined
  }
  // Quick tabs need a fresh thread folder even when a project supplies the host.
  const host = parseRoutableExecutionHostId(
    hasContact
      ? noProject.defaultChatHost
      : noProject.active
        ? noProject.threadHostId
        : cardProps.selectedEphemeralVmRecipeId
          ? null
          : cardProps.selectedRepoExecutionHostId
  )
  return host && host.kind !== 'ssh'
    ? { disabled: false, onOpen: (tab) => open(tab, host.id) }
    : undefined
}

/** What the create form needs to be the start page; inert while it is today's dialog. */
export function useStartPage(args: StartPageArgs) {
  const t = useTranslate()
  const inputs = useStartPageInputs(args)
  const { projectGroupId, readResume } = usePageDraft(args, inputs, t)
  const {
    composer: { cardProps, prompt },
    taskBox,
    agent,
    noProject,
    hostUpdate
  } = args
  const {
    box,
    hasTask,
    command,
    setCommand,
    promptImages,
    setPromptImages,
    sourceMenu,
    setSourceMenu,
    uploading,
    setUploading,
    onUploadFailed,
    inTask,
    nameOpen,
    setNameOpen,
    terminalCommand,
    placement,
    contacts,
    startsThread,
    sourceWorktreeId,
    chat,
    projectless,
    takesImages
  } = inputs
  // A source only starts a new workspace, so another place lets go of it while it still shows.
  const unlinkSource = (): void => {
    if (cardProps.smartNameSelection !== null) {
      cardProps.onClearSmartNameSelection()
    }
  }
  const taskHostId =
    contacts.picked?.hostId ??
    (noProject.active ? noProject.hostId : cardProps.selectedRepoExecutionHostId)
  const startsVm = !noProject.active && Boolean(cardProps.selectedEphemeralVmRecipeId)
  // A group's folder can run in WSL, which only its members tell.
  const startsGroup = !noProject.selected && Boolean(projectGroupId)
  const composerProps: StartPageComposerProps | undefined = taskBox
    ? {
        quickOpen: quickOpenProps(args, contacts.picked !== null, placement.openQuickTab),
        draftScopeKey: taskBox.draftScopeKey,
        showOnlySelectedProject:
          args.modalData.telemetrySource === 'sidebar' &&
          args.modalData.startsWorkspace === true &&
          Boolean(args.modalData.initialRepoId) &&
          !(args.modalData.reopenAnyDraft || args.modalData.resumed) &&
          !noProject.hasChoice,
        startsThread,
        threadListOnly: taskBox.threadListOnly,
        starting: placement.starting || contacts.starting,
        uploading,
        modelPill: chat.modelPill,
        hostUpdate,
        readWorkspaceChoices: () => JSON.stringify(args.composer.snapshotSource),
        prompt: {
          value: prompt.value,
          onChange: (text, images, submitted) => {
            keepSubmitted(taskBox, submitted)
            setPromptImages(takesImages ? images : NO_IMAGES)
            prompt.onChange(takesImages ? text : promptWithImagePaths(text, images))
          }
        },
        task: {
          render: taskBox.render,
          box,
          hasTask,
          worktreeId: contacts.picked ? contacts.homeKey : sourceWorktreeId,
          skillHostId: (startsVm || startsGroup) && !contacts.picked ? undefined : taskHostId,
          skillRepoId: contacts.picked ? undefined : placement.sourceRepoId,
          hostId: taskHostId,
          holdsFiles: contacts.picked
            ? contacts.holdsFiles
            : noProject.active
              ? noProject.hostId === LOCAL_EXECUTION_HOST_ID
              : !startsVm && (taskHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID,
          onUploadingChange: setUploading,
          onUploadFailed
        },
        // A project group's create has no way to pass a terminal its command.
        command: startsThread || !projectGroupId ? { value: command, onChange: setCommand } : null,
        showsName: !startsThread && nameOpen && !inTask,
        showsHost: startPageShowsHost(noProject.runOn, cardProps),
        source:
          !projectless && !contacts.picked && cardProps.selectedProjectId
            ? {
                inTask,
                menu: sourceMenu,
                onMenuChange: setSourceMenu,
                onPick: () => placement.choose(null),
                onCleared: () => setNameOpen(false)
              }
            : null,
        noProject: noProject.offered
          ? {
              selected: projectless,
              blockedReason: noProject.blockedReason,
              onSelect: () => {
                unlinkSource()
                noProject.choose(true)
              },
              onNewChat: () => {
                unlinkSource()
                noProject.choose(true)
                contacts.chooseForNewChat(inputs.written)
              }
            }
          : null,
        contacts: contacts.menu,
        contact: contacts.picked && {
          name: contacts.name ?? contacts.picked.name,
          agent: contacts.agent,
          unavailable: contacts.startDisabled && !contacts.starting && !contacts.waiting
        },
        placement:
          !projectless && cardProps.selectedProjectId
            ? (options) => (
                <StartPagePlacementChip
                  key={JSON.stringify([
                    cardProps.selectedProjectId,
                    cardProps.selectedRepoExecutionHostId,
                    cardProps.repoId
                  ])}
                  options={options}
                  // A project group or a disposable machine has only a new one to offer.
                  value={placement.offered ? placement.workspace : null}
                  workspaces={placement.offered ? placement.workspaces : NO_WORKSPACES}
                  readLastUsed={placement.readLastUsed}
                  isGit={cardProps.selectedRepoIsGit}
                  projectGroup={!!projectGroupId}
                  onChange={(workspace) => {
                    if (workspace) {
                      unlinkSource()
                    }
                    setNameOpen(false)
                    placement.choose(workspace)
                  }}
                  onName={(name) => {
                    placement.choose(null)
                    cardProps.onNameValueChange(name)
                  }}
                  onBrowseSources={(query) => setSourceMenu({ kind: 'search', query })}
                  onOpenOptions={() => {
                    placement.choose(null)
                    if (!cardProps.advancedOpen) {
                      cardProps.onToggleAdvanced()
                    }
                  }}
                />
              )
            : null
      }
    : undefined

  return {
    /** Sends what is in the box, as its own Send does; false where there is no box. */
    submitTask: (): boolean => {
      const { current } = box
      current?.submit?.()
      return current?.submit !== undefined
    },
    startsThread,
    /** What was sent is still being handed over, which needs the form. */
    handingOver: uploading || placement.starting || contacts.starting,
    /** A bot or group brings its own agent, so the agent picker has nothing to wait for. */
    talksToContact: contacts.picked !== null,
    start: contacts.picked ? () => contacts.start(prompt.value, promptImages) : placement.start,
    startDisabled: contacts.picked
      ? contacts.startDisabled
      : placement.startDisabled || noProject.blockedReason !== null,
    terminalCommand,
    /** For an event: the form as it is now. */
    readResume,
    /** Keeps the draft until the workspace is there; a plain terminal is never told the task. */
    readCreateOptions: () => {
      if (!taskBox) {
        return undefined
      }
      const scope = taskBox.draftScopeKey
      const submitted = agent !== null ? taskBox.submitted?.current : null
      const { text, images, document, skillOrigin, pastedTextFiles } =
        submitted ?? readNativeChatComposerDraft(scope)
      return {
        ...(agent !== null || !hasTask
          ? { startPageDraft: { scope, text, images, document, skillOrigin, pastedTextFiles } }
          : {}),
        ...(promptImages.length ? { promptImages } : {}),
        onReopen: () => reopenStartPage(scope)
      }
    },
    composerProps,
    onProjectChange: (id: string): void => {
      noProject.choose(false)
      cardProps.onProjectChange(id, noProject.preferredProjectHostId)
    }
  }
}
