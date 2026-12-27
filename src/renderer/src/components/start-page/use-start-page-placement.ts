import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { quickWorkspacePickerInputs } from '@/lib/workspace/creation/quick-workspace-agent-selection'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { translate } from '@/i18n/i18n'
import { imageSendAttachments } from '@/lib/agent-session/launch/prompt/launch-prompt-images'
import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { startThread } from '@/components/sidebar/threads/start-thread'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'

const NO_WORKSPACES: readonly Worktree[] = []
const NO_PLACES: Readonly<Record<string, string | null>> = {}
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
  const openId = (activeWorkspaceExecutionHostId ?? hostId) === hostId ? activeWorktreeId : null
  const visitedAt = (row: Worktree): number =>
    row.id === openId ? Infinity : (getWorktreeVisitTimestamp(lastVisitedAtByWorktreeId, row) ?? 0)
  // The project folder is first, so it stands in where none was opened yet.
  return workspaces.reduce<Worktree | null>(
    (last, row) => (last === null || visitedAt(row) > visitedAt(last) ? row : last),
    null
  )
}

/** Reports a thread that could not start, unless the user went elsewhere meanwhile. */
async function openThread(
  place: Parameters<typeof startThread>[0],
  isCancelled: () => boolean,
  options: Parameters<typeof startThread>[2]
): Promise<void> {
  cancelPendingBotThreadOpen()
  const intent = watchChatOpenIntent()
  const isLeft = (): boolean => isCancelled() || intent.moved()
  try {
    const { startThread } = await import('@/components/sidebar/threads/start-thread')
    await startThread(place, isLeft, options)
  } catch (error) {
    if (!isLeft()) {
      toast.error(
        error instanceof Error
          ? error.message
          : translate('threads.error', 'Could not start thread')
      )
    }
  } finally {
    intent.stop()
  }
}

export type StartPagePlacementArgs = {
  enabled: boolean
  /** The thread belongs to no project, so there is no place to choose. */
  projectless: boolean
  cardProps: ComposerCardProps
  startsWorkspace: boolean
  /** The places a draft had, for each project it looked at. */
  resumedPlaces: Readonly<Record<string, string | null>> | undefined
  prompt: string
  /** Images `prompt` points at, where a chat takes them. */
  promptImages: readonly NativeChatComposerDraftImage[]
  terminalCommand: string
  agent: TuiAgent | null
  choice: AgentLaunchChoice | undefined
  /** The model, effort and arguments picked with the agent, as its launch takes them. */
  readPickerInputs: () => ReturnType<typeof quickWorkspacePickerInputs>
  onClose: (outcome: ComposerSubmitOutcome) => void
  isCancelled: () => boolean
}

/** Where the start page opens: a thread that has a place already, or a new workspace. */
export function useStartPagePlacement(args: StartPagePlacementArgs) {
  const { enabled, projectless, cardProps, startsWorkspace, prompt, promptImages, agent, choice } =
    args
  const { terminalCommand, readPickerInputs, onClose, isCancelled } = args
  const { repoId, selectedRepoExecutionHostId: hostId, projectOptions } = cardProps
  // A disposable environment and a project group always make their own workspace.
  const offered =
    enabled &&
    !projectless &&
    Boolean(repoId && hostId) &&
    !cardProps.selectedEphemeralVmRecipeId &&
    projectOptions.find((option) => option.id === cardProps.selectedProjectId)?.kind !==
      'project-group'
  const rows = useAppStoreFieldsWhen(
    offered,
    ['worktreesByRepo'],
    (state) => selectWorktreesByRepo(state)[repoId] ?? NO_WORKSPACES,
    NO_WORKSPACES
  )
  const workspaces = useMemo(
    () =>
      rows
        .filter(
          (row) =>
            !row.isArchived &&
            !row.isBare &&
            !row.botOwner &&
            !row.orchestrationProvenance &&
            (row.hostId ?? hostId) === hostId
        )
        .toSorted(
          (a, b) =>
            Number(b.isMainWorktree) - Number(a.isMainWorktree) ||
            b.lastActivityAt - a.lastActivityAt
        ),
    [rows, hostId]
  )
  // Live, as a draft stays mounted while the user works elsewhere.
  const lastUsed = useAppStoreFieldsWhen(
    offered,
    LAST_USED_KEYS,
    (state) => lastUsedWorkspace(state, workspaces, hostId),
    null
  )
  // For each project looked at, the chosen workspace's id, or null for a new one.
  const [places, setPlaces] = useState(args.resumedPlaces ?? NO_PLACES)
  const projectKey = `${hostId} ${repoId}`
  let placeId = places[projectKey]
  // Decided once for each project, so a workspace added meanwhile does not move what is being written.
  if (placeId === undefined && workspaces.length > 0) {
    const startsNew = startsWorkspace || prefersNewWorkspace()
    placeId = startsNew ? null : (lastUsed?.id ?? null)
    setPlaces({ ...places, [projectKey]: placeId })
  }
  const workspace = workspaces.find((row) => row.id === placeId) ?? null
  const [starting, setStarting] = useState(false)

  const start = useCallback(async (): Promise<void> => {
    const place =
      workspace && hostId ? { id: workspace.id, hostId: workspace.hostId ?? hostId } : null
    if ((!place && !projectless) || starting) {
      return
    }
    setStarting(true)
    await openThread(place, isCancelled, {
      agent,
      ...(agent === null && terminalCommand ? { terminalCommand } : {}),
      onOpening: () => onClose('created'),
      launch: {
        ...(agent && prompt.trim()
          ? {
              prompt,
              ...(promptImages.length
                ? { promptAttachments: imageSendAttachments(promptImages) }
                : {}),
              // These agents read a prompt only once they have started.
              promptDelivery:
                TUI_AGENT_CONFIG[agent].promptInjectionMode === 'stdin-after-start'
                  ? 'submit-after-ready'
                  : 'auto-submit'
            }
          : {}),
        requestedSurface: choice?.requestedSurface,
        selectedExecutionHostId: choice?.executionHostId,
        launchSource: 'new_workspace_composer',
        ...readPickerInputs().launchInputs
      }
    })
    setStarting(false)
  }, [
    workspace,
    hostId,
    projectless,
    starting,
    isCancelled,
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
    lastUsed,
    places,
    sourceWorktreeId: (workspace ?? workspaces.find((row) => row.isMainWorktree))?.id,
    choose: (next: Worktree | null) => setPlaces({ ...places, [projectKey]: next?.id ?? null }),
    startsThread: projectless || workspace !== null,
    start,
    starting,
    startDisabled: starting || (!projectless && cardProps.selectedRepoRequiresConnection)
  }
}
