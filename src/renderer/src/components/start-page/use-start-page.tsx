import { useEffect, useRef, useState } from 'react'
import type { UseComposerStateResult } from '@/hooks/useComposerState'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { promptWithImagePaths } from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Worktree } from '#shared/worktree/types'
import {
  asksForNewWorkspace,
  isReopenedCreate,
  type ComposerAgentPick,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { StartPageComposerProps } from './start-page-composer-props'
import { reopenStartPage } from './start-page-drafts'
import { startPageResume } from './start-page-resume'
import { startPageTaskTitle } from './start-page-title'
import { StartPagePlacementChip } from './StartPagePlacementChip'
import { useMemberBranches } from './use-member-branches'
import type { NoProjectChoice } from './use-no-project-choice'
import { useStartPageDraftReport } from './use-start-page-draft-report'
import { type StartPagePlacementArgs, useStartPagePlacement } from './use-start-page-placement'
import { useStartPageChat } from './use-start-page-chat'
import { useStartPageTask } from './use-start-page-task'

const NO_IMAGES: readonly NativeChatComposerDraftImage[] = []
const NO_WORKSPACES: readonly Worktree[] = []

export type StartPageTaskSource = {
  draftScopeKey: string
  fullPage: boolean
  render: StartPageComposerProps['task']['render']
}

/** What the create form needs to be the start page; inert while it is today's dialog. */
export function useStartPage({
  modalData,
  composer: { cardProps, prompt, snapshotSource, readFilled },
  taskBox,
  noProject,
  agent,
  readAgentPick,
  choice,
  readPickerInputs,
  changed,
  onDraftChange,
  onClose,
  isCancelled
}: {
  modalData: ComposerModalData
  composer: Pick<UseComposerStateResult, 'cardProps' | 'prompt' | 'snapshotSource' | 'readFilled'>
  taskBox: StartPageTaskSource | undefined
  noProject: NoProjectChoice
  agent: TuiAgent | null
  readAgentPick: () => ComposerAgentPick | undefined
  choice: AgentLaunchChoice | undefined
  readPickerInputs: StartPagePlacementArgs['readPickerInputs']
  /** The user changed something the opener did not bring. */
  changed: boolean
  onDraftChange: ((draft: StartPageDraft) => void) | undefined
  onClose: StartPagePlacementArgs['onClose']
  isCancelled: () => boolean
}) {
  const t = useTranslate()
  const {
    box,
    draft: task,
    hasTask
  } = useStartPageTask(taskBox?.draftScopeKey ?? null, modalData.initialPrompt)
  const [command, setCommand] = useState(modalData.resumed?.command ?? '')
  const [promptImages, setPromptImages] = useState(NO_IMAGES)
  const [sourceRequest, setSourceRequest] = useState(0)
  const hasName = cardProps.name.trim() !== '' || cardProps.smartNameSelection !== null
  // Clearing the name keeps its row, which still has the cursor.
  const [nameOpen, setNameOpen] = useState(hasName)
  if (hasName && !nameOpen) {
    setNameOpen(true)
  }
  // What the open search for an issue, PR or branch goes back to if nothing is picked.
  const [browsing, setBrowsing] = useState<{
    typed: boolean
    name: string
    workspace: Worktree | null
  } | null>(null)
  const [choosesHost, setChoosesHost] = useState(false)
  const terminalCommand = agent === null ? command.trim() : ''
  const placement = useStartPagePlacement({
    enabled: taskBox !== undefined,
    projectless: noProject.selected,
    cardProps,
    startsWorkspace: asksForNewWorkspace(modalData),
    resumedPlaces: modalData.resumed?.places,
    prompt: prompt.value,
    promptImages,
    terminalCommand,
    agent,
    choice,
    readPickerInputs,
    onClose,
    isCancelled
  })
  const { startsThread } = placement
  const { smartNameSelection } = cardProps
  if (browsing && startsThread) {
    setBrowsing(null)
  } else if (smartNameSelection && browsing?.typed !== false) {
    // Clearing what was picked is back in the search, with no # left to give back.
    setBrowsing({ typed: false, name: '', workspace: browsing?.workspace ?? null })
  }
  const browseSources = (query: string, typed: boolean): void => {
    setBrowsing({ typed, name: cardProps.name, workspace: placement.workspace })
    placement.choose(null)
    setSourceRequest((count) => count + 1)
    cardProps.onNameValueChange(query)
  }
  const cancelBrowsing = (literal = ''): void => {
    if (!browsing) {
      return
    }
    setBrowsing(null)
    setSourceRequest(0)
    setNameOpen(false)
    cardProps.onNameValueChange(browsing.name)
    placement.choose(browsing.workspace)
    if (browsing.typed && literal) {
      box.current?.insertTypedText(literal)
    }
    requestAnimationFrame(() => {
      // A click that closed the search may have gone to another field.
      if (document.activeElement === document.body) {
        box.current?.focus()
      }
    })
  }
  // A # in the middle of a sentence leaves the number it stood for.
  const linkedNumber = /^(?:[#!]\d+|[A-Z][A-Z\d]*-\d+)(?=\s|$)/.exec(
    smartNameSelection?.label ?? ''
  )?.[0]
  const completesText = useRef(false)
  useEffect(() => {
    if (completesText.current && smartNameSelection) {
      completesText.current = false
      if (linkedNumber) {
        box.current?.insertTypedText(`${linkedNumber} `)
      }
    }
  }, [box, linkedNumber, smartNameSelection])
  const sourceWorktreeId = noProject.selected ? undefined : placement.sourceWorktreeId
  const chat = useStartPageChat({
    scope: taskBox?.draftScopeKey,
    agent,
    choice,
    readPickerInputs,
    worktreeId: sourceWorktreeId
  })
  const projectless = noProject.selected
  const project = cardProps.projectOptions.find(({ id }) => id === cardProps.selectedProjectId)
  const projectGroupId = project?.kind === 'project-group' ? project.projectGroupId : null
  const reopened = isReopenedCreate(modalData)
  const details =
    changed || reopened ? [cardProps.name, cardProps.note, cardProps.branchNameOverride ?? ''] : []
  const title = [startPageTaskTitle(task, t), command, ...details]
    .map((text) => text.trim())
    .find(Boolean)
  const members = useMemberBranches(
    taskBox && cardProps.selectedRepoProjectId,
    modalData.resumed?.members
  )
  const resume = taskBox
    ? startPageResume({
        modalData,
        cardProps,
        form: snapshotSource,
        projectGroupId,
        resumed: { places: placement.places, command, projectless, agent: readAgentPick(), members }
      })
    : null
  useStartPageDraftReport({
    onDraftChange,
    // A create that failed is worth keeping without a word typed.
    title:
      title ??
      (reopened || hasTask
        ? taskBox?.fullPage
          ? t('threads.newChat', 'New chat')
          : startsThread
            ? t('threads.new', 'New thread')
            : t('startPage.newWorkspace', 'New workspace')
        : ''),
    repoId: projectless ? null : resume?.initialRepoId || null,
    projectGroupId: projectless ? null : projectGroupId,
    startsTerminal: agent === null,
    restored: modalData.resumed !== undefined,
    resume,
    readFilled
  })

  const composerProps: StartPageComposerProps | undefined = taskBox
    ? {
        startsThread,
        fullPage: taskBox.fullPage,
        starting: placement.starting,
        modelPill: chat.modelPill,
        prompt: {
          value: prompt.value,
          onChange: (text, images) => {
            setPromptImages(chat.takesImages ? images : NO_IMAGES)
            prompt.onChange(chat.takesImages ? text : promptWithImagePaths(text, images))
          }
        },
        task: {
          render: taskBox.render,
          box,
          hasTask,
          worktreeId: sourceWorktreeId,
          holdsFiles: noProject.startsHere
        },
        // A project group's create has no way to pass a terminal its command.
        command: startsThread || !projectGroupId ? { value: command, onChange: setCommand } : null,
        showsName: !startsThread && (nameOpen || sourceRequest > 0),
        runTarget: {
          shown:
            choosesHost ||
            Boolean(cardProps.selectedEphemeralVmRecipeId) ||
            (cardProps.selectedRepoExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) !==
              LOCAL_EXECUTION_HOST_ID,
          onPicked: () => setChoosesHost(false)
        },
        source:
          !projectless && cardProps.selectedProjectId
            ? {
                linked: smartNameSelection !== null,
                browse: (typed) => {
                  completesText.current = typed && task.text.trim() !== ''
                  browseSources('', typed)
                },
                cancel: browsing && !smartNameSelection ? cancelBrowsing : null
              }
            : null,
        sourceRequest,
        noProject: noProject.offered
          ? { selected: projectless, onSelect: () => noProject.choose(true) }
          : null,
        onUseNewWorkspace: placement.busy ? () => placement.choose(null) : null,
        placement:
          !projectless && cardProps.selectedProjectId ? (
            <StartPagePlacementChip
              // A project group or a disposable machine has only a new one to offer.
              value={placement.offered ? placement.workspace : null}
              workspaces={placement.offered ? placement.workspaces : NO_WORKSPACES}
              isGit={cardProps.selectedRepoIsGit}
              namesWorktree={taskBox.fullPage}
              onChange={(workspace) => {
                setSourceRequest(0)
                setNameOpen(false)
                setChoosesHost(false)
                placement.choose(workspace)
              }}
              onName={(name) => {
                placement.choose(null)
                setSourceRequest(0)
                cardProps.onNameValueChange(name)
              }}
              onBrowseSources={(query) => {
                completesText.current = false
                browseSources(query, false)
              }}
              onChooseHost={
                !modalData.lockProject &&
                (cardProps.projectHostSetupOptions?.length || cardProps.ephemeralVmRecipes?.length)
                  ? () => setChoosesHost(true)
                  : undefined
              }
              onOpenOptions={() => {
                placement.choose(null)
                if (!cardProps.advancedOpen) {
                  cardProps.onToggleAdvanced()
                }
              }}
            />
          ) : null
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
    start: placement.start,
    startDisabled: placement.startDisabled,
    terminalCommand,
    /** Keeps the draft until the workspace is there; a plain terminal is never told the task. */
    createOptions: taskBox && {
      ...(agent !== null || !hasTask
        ? { startPageDraft: { scope: taskBox.draftScopeKey, text: task.text } }
        : {}),
      ...(promptImages.length ? { promptImages } : {}),
      onReopen: () => reopenStartPage(taskBox.draftScopeKey)
    },
    composerProps,
    onProjectChange: (id: string): void => {
      noProject.choose(false)
      cardProps.onProjectChange(id)
    }
  }
}
