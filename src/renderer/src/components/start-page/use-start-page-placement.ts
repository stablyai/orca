import { botMentionsAt } from '#shared/bots/turns/bot-mention-context'
import {
  type ComposerHostPairing,
  readComposerHostPairing
} from '@/lib/workspace/creation/composer-host-pairing'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { quickWorkspacePickerInputs } from '@/lib/workspace/creation/quick-workspace-agent-selection'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { type ChatOpenIntent, watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { translate } from '@/i18n/i18n'
import { imageSendAttachments } from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { startThread } from '@/components/sidebar/threads/start-thread'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { createPlaceRowsSelector } from '@/store/workspaces/catalog/worktree-list-projections'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  opensInThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import { isTuiAgent, TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { StartPageQuickTab } from '@/lib/workspace/creation/start-page-composer-props'
import type { Worktree } from '#shared/worktree/types'
import { lastStartPageContactSaver } from './last-start-page-contact'

const NO_WORKSPACES: readonly Worktree[] = []
const NO_PLACES: Readonly<Record<string, string | null>> = {}
const ALWAYS_IN_FRONT = (): boolean => true
const LAST_USED_KEYS = [
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'lastVisitedAtByWorktreeId'
] as const

function prefersNewWorkspace(): boolean {
  return unifiedSidebarView(useAppStore.getState().settings)?.newChatsStartIn === 'new'
}

/** The one that is open, else the one the user opened last; what agents did in others does not count. */
function lastUsedWorkspace(
  {
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    lastVisitedAtByWorktreeId
  }: Pick<AppState, (typeof LAST_USED_KEYS)[number]>,
  workspaces: readonly Worktree[],
  hostId: ExecutionHostId | null | undefined
): Worktree | null {
  // The same id on another computer is another workspace.
  const activeHostId = activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
  const openId =
    activeWorktreeId &&
    (activeHostId === hostId ||
      workspaces.some(
        (row) => row.id === activeWorktreeId && worktreeOwnerMatchesHost(row, activeHostId)
      ))
      ? activeWorktreeId
      : null
  const visitedAt = (row: Worktree): number =>
    row.id === openId ? Infinity : (getWorktreeVisitTimestamp(lastVisitedAtByWorktreeId, row) ?? 0)
  // The project folder is first, so it stands in where none was opened yet.
  return workspaces.reduce<Worktree | null>(
    (last, row) => (last === null || visitedAt(row) > visitedAt(last) ? row : last),
    null
  )
}

type ThreadOptions = NonNullable<Parameters<typeof startThread>[2]> & {
  /** Runs once the agent has what it was sent, or has started with nothing to send. */
  onArrived?: () => void
}

/** Opens the thread, or starts it in the background once the user left the page for something else. */
async function openThread(
  place: Parameters<typeof startThread>[0],
  projectlessHostId: ExecutionHostId | null,
  isCancelled: () => boolean,
  isInFront: () => boolean,
  onClose: (outcome: ComposerSubmitOutcome) => void,
  { onArrived, ...options }: ThreadOptions
): Promise<void> {
  const sends = Boolean(
    options.launch?.prompt ||
    options.launch?.promptAttachments?.length ||
    options.agent === null ||
    options.terminalCommand
  )
  const sent: { arrived: boolean | Promise<boolean> } = { arrived: false }
  const putAway = (): void => onClose(sends ? 'sending' : 'created')
  const launch: typeof options = {
    ...options,
    // Leaving for a workspace elsewhere must not move the thread there.
    ...(!place && projectlessHostId ? { projectlessHostId } : {}),
    onOpening: putAway,
    onStarted: (arrived) => {
      sent.arrived = arrived
      if (onArrived) {
        void Promise.resolve(arrived).then((didArrive) => didArrive && onArrived())
      }
    }
  }
  let intent: ChatOpenIntent | undefined
  if (isInFront()) {
    cancelPendingBotThreadOpen()
    intent = watchChatOpenIntent()
  }
  const isLeft = (): boolean => isCancelled() || !isInFront() || intent?.moved() === true
  try {
    const { startThread } = await import('@/components/sidebar/threads/start-thread')
    const staysHere =
      intent && ((await startThread(place, isLeft, launch)) || isCancelled() || isInFront())
    // A plain terminal is not opened behind the user, so its command waits as a draft.
    if (!staysHere && !isCancelled() && options.agent !== null) {
      if (sends) {
        putAway()
      }
      await startThread(place, isCancelled, { ...launch, inBackground: true })
    }
  } catch (error) {
    if (!isCancelled() && !(isInFront() && intent?.moved())) {
      toast.error(
        error instanceof Error
          ? error.message
          : translate('threads.error', 'Could not start thread')
      )
    }
  } finally {
    intent?.stop()
  }
  // Out of sight, the page cannot show that what it sent did not get through.
  if (sends && !options.quickTab && !isInFront() && !isCancelled()) {
    onClose((await sent.arrived) ? 'created' : 'unsent')
  }
}

export type StartPagePlacementArgs = {
  enabled: boolean
  /** The thread belongs to no project, so there is no place to choose. */
  projectless: boolean
  /** Where such a thread runs. */
  projectlessHostId: ExecutionHostId | null
  projectlessPairing?: ComposerHostPairing
  cardProps: ComposerCardProps
  startsWorkspace: boolean
  /** Something is written for the place shown. */
  started: boolean
  /** The places a draft had, for each project it looked at. */
  resumedPlaces: Readonly<Record<string, string | null>> | undefined
  prompt: string
  /** Images `prompt` points at, where a chat takes them. */
  promptImages: readonly NativeChatComposerDraftImage[]
  terminalCommand: string
  agent: string | null
  choice: AgentLaunchChoice | undefined
  /** The model, effort and arguments picked with the agent, as its launch takes them. */
  readPickerInputs: () => ReturnType<typeof quickWorkspacePickerInputs>
  onClose: (outcome: ComposerSubmitOutcome) => void
  isCancelled: () => boolean
  /** Absent in the dialog, which starts no threads. */
  isInFront: (() => boolean) | undefined
}

async function whileStarting(
  setStarting: (starting: boolean) => void,
  run: () => Promise<void>
): Promise<void> {
  setStarting(true)
  try {
    await run()
  } finally {
    setStarting(false)
  }
}

/** Where the start page opens: a thread that has a place already, or a new workspace. */
export function useStartPagePlacement(args: StartPagePlacementArgs) {
  const {
    enabled,
    projectless,
    projectlessHostId,
    projectlessPairing,
    cardProps,
    startsWorkspace,
    started,
    prompt,
    promptImages
  } = args
  const { agent, choice, terminalCommand, readPickerInputs, onClose, isCancelled } = args
  const { isInFront = ALWAYS_IN_FRONT } = args
  const { repoId, selectedRepoExecutionHostId: hostId, projectOptions } = cardProps
  // A disposable environment and a project group always make their own workspace.
  const offered =
    enabled &&
    !projectless &&
    Boolean(repoId && hostId) &&
    !cardProps.selectedEphemeralVmRecipeId &&
    projectOptions.find((option) => option.id === cardProps.selectedProjectId)?.kind !==
      'project-group'
  const [placeRows] = useState(createPlaceRowsSelector)
  const rows = useAppStoreFieldsWhen(
    offered,
    ['worktreesByRepo'],
    (state) => placeRows(selectWorktreesByRepo(state)[repoId] ?? NO_WORKSPACES),
    NO_WORKSPACES
  )
  const projectWorkspaces = useMemo(
    () =>
      rows
        .filter(
          (row) =>
            !row.isArchived &&
            !row.isBare &&
            !row.botOwner &&
            !row.orchestrationProvenance &&
            (hostId ? worktreeOwnerMatchesHost(row, hostId) : false)
        )
        .toSorted(
          (a, b) =>
            Number(b.isMainWorktree) - Number(a.isMainWorktree) ||
            b.lastActivityAt - a.lastActivityAt
        ),
    [rows, hostId]
  )
  const ownership = useWindowOwnershipSnapshot()
  // Another window draws the tabs of the ones it owns, so no thread can start there from here.
  const workspaces = useMemo(
    () => projectWorkspaces.filter((row) => opensInThisWindow(row.id, hostId, ownership)),
    [projectWorkspaces, hostId, ownership]
  )
  // For each project looked at, the chosen workspace's id, or null for a new one.
  const [places, setPlaces] = useState(args.resumedPlaces ?? NO_PLACES)
  const projectKey = `${hostId} ${repoId}`
  let placeId = places[projectKey]
  // What is written while none is listed is for a new workspace, whatever is listed later.
  const needsDefault = offered && placeId === undefined && (workspaces.length > 0 || started)
  const lastUsed = useAppStoreFieldsWhen(
    needsDefault && !startsWorkspace && !prefersNewWorkspace(),
    LAST_USED_KEYS,
    (state) => lastUsedWorkspace(state, workspaces, hostId),
    null
  )
  // Decided once for each project, so a workspace added meanwhile does not move what is being written.
  if (needsDefault) {
    placeId = lastUsed?.id ?? null
    setPlaces({ ...places, [projectKey]: placeId })
  }
  // Only a new workspace can start from a source, which stays linked across a change of project.
  const chosenId = cardProps.smartNameSelection === null ? placeId : null
  const workspace = useMemo(
    () => (chosenId == null ? null : (workspaces.find((row) => row.id === chosenId) ?? null)),
    [workspaces, chosenId]
  )
  const [starting, setStarting] = useState(false)

  const start = useCallback(async (): Promise<void> => {
    const place = workspace && hostId ? { id: workspace.id, hostId } : null
    if (starting || (projectless ? !projectlessHostId : !place)) {
      return
    }
    const forgetContact = projectless && agent ? lastStartPageContactSaver(null) : undefined
    await whileStarting(setStarting, () =>
      openThread(place, projectlessHostId, isCancelled, isInFront, onClose, {
        agent,
        ...(projectless && { projectlessPairing }),
        onArrived: forgetContact,
        ...(agent === null && terminalCommand ? { terminalCommand } : {}),
        launch: {
          ...(agent && prompt.trim()
            ? {
                prompt,
                ...(promptImages.length
                  ? { promptAttachments: imageSendAttachments(promptImages) }
                  : {}),
                // These agents read a prompt only once they have started.
                promptDelivery:
                  isTuiAgent(agent) &&
                  TUI_AGENT_CONFIG[agent].promptInjectionMode === 'stdin-after-start'
                    ? 'submit-after-ready'
                    : 'auto-submit'
              }
            : {}),
          requestedSurface:
            choice?.route === 'structured-native-chat' && botMentionsAt(prompt).length
              ? 'chat'
              : choice?.requestedSurface,
          selectedExecutionHostId: choice?.executionHostId,
          launchSource: 'new_workspace_composer',
          ...readPickerInputs().launchInputs
        }
      })
    )
  }, [
    workspace,
    hostId,
    projectless,
    projectlessHostId,
    projectlessPairing,
    starting,
    isCancelled,
    isInFront,
    agent,
    terminalCommand,
    onClose,
    prompt,
    promptImages,
    choice,
    readPickerInputs
  ])

  return {
    offered: offered && workspaces.length > 0,
    workspaces,
    workspace,
    readLastUsed: () => lastUsedWorkspace(useAppStore.getState(), workspaces, hostId),
    places,
    sourceWorktreeId: (workspace ?? projectWorkspaces.find((row) => row.isMainWorktree))?.id,
    sourceRepoId: offered ? repoId : undefined,
    choose: (next: Worktree | null) => setPlaces({ ...places, [projectKey]: next?.id ?? null }),
    startsThread: projectless || workspace !== null,
    start,
    openQuickTab: (tab: StartPageQuickTab, target: ExecutionHostId, inWorkspace: boolean) => {
      if (starting) {
        return
      }
      const place = inWorkspace && workspace && hostId ? { id: workspace.id, hostId } : null
      // A plain tab consumes nothing from the form. Park it once navigation succeeds.
      void whileStarting(setStarting, () =>
        openThread(place, target, isCancelled, isInFront, onClose, {
          projectlessPairing:
            target === projectlessHostId ? projectlessPairing : readComposerHostPairing(target),
          agent: null,
          quickTab: tab,
          launch: { launchSource: 'new_workspace_composer' }
        })
      )
    },
    starting,
    startDisabled: starting || (!projectless && cardProps.selectedRepoRequiresConnection)
  }
}
