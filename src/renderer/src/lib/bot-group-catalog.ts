import { findBotGroupRoom, type BotGroup } from '../../../shared/bots/bot-group'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { botGroupRoomLabel } from './bot-group-room-label'
import { refreshBotHostGroups } from './bot-group-list'
import { botTarget, callBotRpc } from './bot-hosts'
import { callBotGroupRpc } from './bot-group-rpc'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { blocksFolderWorkspaceActivation } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen, watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from './workspace/ownership/folder-workspace-runtime-owner'
import { splitWindowsElsewhere } from './workspace/ownership/window-ownership-client'
import {
  isFromOwnerRouting,
  raiseGroupRoomTab,
  routeGroupRoomToOwner
} from './workspace/ownership/route-bot-open'
import type { AppState } from '../store/types'
import {
  selectActiveTabForWorktree,
  selectFrontTab
} from '../store/slices/tabs/active-tab-selection'

/** The tab of one room in the group: the original room's, or a thread's. */
export function roomTab(
  state: AppState,
  group: Pick<BotGroup, 'folderWorkspaceId'>,
  roomId: string
) {
  return state.unifiedTabsByWorktree[folderWorkspaceKey(group.folderWorkspaceId)]?.find(
    (tab) => tab.contentType === 'room' && tab.entityId === roomId
  )
}

export function roomTabIsElsewhere(
  group: Pick<BotGroup, 'folderWorkspaceId' | 'hostId'>,
  tabId: string
): boolean {
  return splitWindowsElsewhere(folderWorkspaceKey(group.folderWorkspaceId), group.hostId).some(
    (entry) => entry.tabIds.includes(tabId)
  )
}

function showRoomTab(workspace: string, tabId: string): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(workspace, groupId)
  }
  state.activateTab(tabId, { worktreeId: workspace })
  state.setActiveTabType('agent-session', workspace)
}

/** Restores the group's last local thread when returning, or opens the requested room. */
export async function openBotGroup(group: BotGroup, threadId?: string): Promise<string | null> {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const state = useAppStore.getState()
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  // Activation can change the remembered tab, so resolve the destination before opening the home.
  const front = threadId === undefined ? selectActiveTabForWorktree(state, workspace) : null
  const frontThreadId =
    front?.contentType === 'room' &&
    front !== selectFrontTab(state) &&
    !roomTabIsElsewhere(group, front.id)
      ? findBotGroupRoom([group], front.entityId)?.threadId
      : undefined
  const roomId = threadId ?? frontThreadId ?? group.id
  const current =
    front && frontThreadId
      ? () => {
          const tab = selectActiveTabForWorktree(useAppStore.getState(), workspace)
          return (
            tab?.id === front.id &&
            tab.contentType === 'room' &&
            tab.entityId === roomId &&
            !roomTabIsElsewhere(group, tab.id)
          )
        }
      : undefined
  const opened = await openBotGroupRoom(
    group,
    roomId,
    botGroupRoomLabel(group, roomId === group.id ? undefined : roomId),
    current
  )
  return opened ? roomId : null
}

/** A new thread in the group, opened in its own room tab beside the others. */
export async function startBotGroupThread(group: BotGroup): Promise<void> {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const environmentId = runtimeTargetEnvironmentId(botTarget(group))
  const openTab =
    environmentId !== null && serverLayoutApplyRoute(environmentId, workspace) === null
  const { group: saved, threadId } = await callBotGroupRpc<{ group: BotGroup; threadId: string }>(
    group,
    'bots.groups.newThread',
    openTab ? { groupId: group.id } : { groupId: group.id, openTab: false }
  )
  await refreshBotHostGroups(group.hostId)
  await openBotGroupRoom(saved, threadId, botGroupRoomLabel(saved, threadId))
}

/** A room whose home can't open; a blocked path has already shown its own notice. */
export class BotGroupRoomUnavailableError extends Error {
  constructor(
    message: string,
    readonly userNotified: boolean
  ) {
    super(message)
  }
}

function homeUnavailable(group: BotGroup, userNotified: boolean): BotGroupRoomUnavailableError {
  return new BotGroupRoomUnavailableError(
    translate(
      'bots.groups.homeUnavailable',
      'The home workspace for “{{name}}” on {{host}} is unavailable.',
      {
        name: group.name,
        host: selectExecutionHostDisplayLabel(useAppStore.getState(), group.hostId)
      }
    ),
    userNotified
  )
}

/** Whether the home can come up here; activating one that can't says why. */
function homeCanOpen(state: AppState, group: BotGroup): boolean {
  const { folderWorkspaceId, hostId } = group
  return (
    findFolderWorkspaceOwner(state, folderWorkspaceId, hostId) !== null &&
    !blocksFolderWorkspaceActivation(
      state.getFreshFolderWorkspacePathStatus(
        { scope: 'folder-workspace', folderWorkspaceId },
        {
          runtimeEnvironmentId: getRuntimeEnvironmentIdForFolderWorkspace(
            state,
            folderWorkspaceId,
            hostId
          )
        }
      )
    )
  )
}

/**
 * Opens one room of the group, the original or a thread, focusing its tab or adding it. True once
 * this window or another shows it, or main handed it to the window holding the home; false when
 * something newer came first.
 */
export async function openBotGroupRoom(
  group: BotGroup,
  roomId: string,
  label: string,
  current?: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  // Read before the first await: the routed open's mark lasts only for its synchronous part.
  const fromOwnerRouting = isFromOwnerRouting()
  const handOff = async (): Promise<boolean> => {
    const routed = fromOwnerRouting ? null : routeGroupRoomToOwner(group, roomId)
    if (routed && !(await waitForPromiseWithSignal(routed, signal))) {
      throw homeUnavailable(group, false)
    }
    return routed !== null
  }
  // The window holding the home reads the folders itself, so a lost server can't keep it down.
  if (current?.() !== false && !signal?.aborted && (await handOff())) {
    return true
  }
  try {
    await waitForPromiseWithSignal(
      useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(group))
      }),
      signal
    )
  } catch (error) {
    if (current?.() !== false && !signal?.aborted) {
      throw error
    }
  }
  if (current?.() === false || signal?.aborted) {
    return false
  }
  // The home may have moved to another window during the read.
  if (await handOff()) {
    return true
  }
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const showHere = (tabId: () => string): true => {
    // Group homes are not sidebar rows, so there is nothing to reveal.
    const outcome = activateAndRevealFolderWorkspaceWithOutcome(group.folderWorkspaceId, {
      executionHostId: group.hostId,
      revealInSidebar: false,
      // Its surface is the room, which another window may hold: never a seeded terminal.
      providesInitialSurface: true,
      fromOwnerRouting
    })
    if ('refused' in outcome) {
      throw homeUnavailable(group, outcome.refused.failureNotified)
    }
    showRoomTab(workspace, tabId())
    return true
  }
  const before = useAppStore.getState()
  const existing = roomTab(before, group, roomId)
  if (existing) {
    return showHere(() => existing.id)
  }
  const drawHere = (tabId?: string): string =>
    useAppStore.getState().createUnifiedTab(workspace, 'room', {
      ...(tabId ? { id: tabId } : {}),
      entityId: roomId,
      executionHostId: group.hostId,
      label
    }).id
  if (!homeCanOpen(before, group)) {
    return showHere(drawHere)
  }
  const firstGroupId =
    before.activeGroupIdByWorktree[workspace] ?? before.ensureWorktreeRootGroup(workspace)
  // Read again: a home's first group makes main's frame draw it, which can replace that group.
  const state = useAppStore.getState()
  const groupId = state.activeGroupIdByWorktree[workspace] ?? firstGroupId
  if (!groupId) {
    return showHere(drawHere)
  }
  // Main is asked before the home comes up: only it knows when another window shows the room.
  const tabId = createBrowserUuid()
  const sent = openContentTabThroughLayoutOwner(state, {
    worktreeId: workspace,
    entityId: roomId,
    command: {
      type: 'openRoomTab',
      tabId,
      botGroupId: roomId,
      groupId,
      ...newGroupSplitOf(state, workspace, groupId, tabId)
    },
    facts: { label },
    shown: () => {},
    drawHere: () => (signal?.aborted ? null : drawHere(tabId))
  })
  if (!sent) {
    return showHere(drawHere)
  }
  // A caller with its own `current` already watches for a newer navigation.
  const intent = current ? null : watchChatOpenIntent()
  try {
    const shownId = await waitForPromiseWithSignal(
      new Promise<string | null>((resolve) => afterPendingTab(tabId, resolve)),
      signal
    )
    if (current?.() === false || intent?.moved() || signal?.aborted) {
      return false
    }
    if (shownId === null) {
      throw homeUnavailable(group, false)
    }
    const drawn = useAppStore.getState().getTab(shownId) !== null
    const raised = drawn ? null : raiseGroupRoomTab(group, shownId)
    if (!raised) {
      return showHere(() => shownId)
    }
    if (!(await waitForPromiseWithSignal(raised, signal))) {
      throw homeUnavailable(group, false)
    }
    return true
  } finally {
    intent?.stop()
  }
}

/** The room in front, the group's or a thread's, for the sidebar's current row. */
export function selectActiveBotGroupRoomId(state: AppState): string | null {
  const tab = selectFrontTab(state)
  return tab?.contentType === 'room' ? tab.entityId : null
}

/** Deletes the group on its host, then closes its room tab. */
export async function deleteBotGroup(group: BotGroup): Promise<void> {
  await callBotRpc(group, 'bots.groups.delete', { groupId: group.id })
  const state = useAppStore.getState()
  for (const roomId of [group.id, ...(group.threads ?? []).map((thread) => thread.id)]) {
    const room = roomTab(state, group, roomId)
    if (room) {
      state.closeUnifiedTab(room.id)
    }
  }
  await refreshBotHostGroups(group.hostId)
}
