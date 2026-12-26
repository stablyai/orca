import { useState } from 'react'
import type { UseComposerStateResult } from '@/hooks/useComposerState'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  asksForNewWorkspace,
  isReopenedCreate,
  type ComposerAgentPick,
  type ComposerModalData
} from '../new-workspace/composer/composer-modal-data'
import { NO_PROJECT_OPTION_ID } from '../new-workspace/project-selection/no-project-option'
import type { StartPageComposerProps } from './start-page-composer-props'
import { reopenStartPage } from './start-page-drafts'
import { startPageResume } from './start-page-resume'
import { startPageTaskTitle } from './start-page-title'
import { StartPagePlacementChip } from './StartPagePlacementChip'
import { useMemberBranches } from './use-member-branches'
import type { NoProjectChoice } from './use-no-project-choice'
import { useStartPageDraftReport } from './use-start-page-draft-report'
import { type StartPagePlacementArgs, useStartPagePlacement } from './use-start-page-placement'
import { useStartPageTask } from './use-start-page-task'

export type StartPageTaskSource = {
  draftScopeKey: string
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
  const [sourceRequest, setSourceRequest] = useState(0)
  const terminalCommand = agent === null ? command.trim() : ''
  const placement = useStartPagePlacement({
    enabled: taskBox !== undefined,
    projectless: noProject.selected,
    cardProps,
    startsWorkspace: asksForNewWorkspace(modalData),
    resumedPlaces: modalData.resumed?.places,
    prompt: prompt.value,
    terminalCommand,
    agent,
    choice,
    readPickerInputs,
    onClose,
    isCancelled
  })
  const { startsThread } = placement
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
        ? startsThread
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
        starting: placement.starting,
        prompt,
        task: {
          render: taskBox.render,
          box,
          hasTask,
          worktreeId: projectless ? undefined : placement.sourceWorktreeId
        },
        // A project group's create has no way to pass a terminal its command.
        command: startsThread || !projectGroupId ? { value: command, onChange: setCommand } : null,
        sourceRequest,
        noProject: noProject.offered
          ? { selected: projectless, onSelect: () => noProject.choose(true) }
          : null,
        onUseNewWorkspace: placement.busy ? () => placement.choose(null) : null,
        placement: placement.offered ? (
          <StartPagePlacementChip
            value={placement.workspace}
            workspaces={placement.workspaces}
            isGit={cardProps.selectedRepoIsGit}
            onChange={(workspace) => {
              setSourceRequest(0)
              placement.choose(workspace)
            }}
            onBrowseSources={() => {
              placement.choose(null)
              setSourceRequest((count) => count + 1)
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
      onReopen: () => reopenStartPage(taskBox.draftScopeKey)
    },
    composerProps,
    onProjectChange: (id: string): void => {
      noProject.choose(id === NO_PROJECT_OPTION_ID)
      if (id !== NO_PROJECT_OPTION_ID) {
        cardProps.onProjectChange(id)
      }
    }
  }
}
