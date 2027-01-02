import { toast } from 'sonner'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { translate } from '@/i18n/i18n'
import { paletteChatId } from '@/lib/workspace/search/palette/palette-chat-id'
import { botGroupRoomLabel } from './bot-group-room-label'
import { bringHomeUpWithReturn } from './bot-group-home-return'
import {
  BotGroupRoomUnavailableError,
  homeUnavailable,
  roomNotOpened
} from './bot-group-room-open-error'
import { lastShownThread, roomTab } from './bot-group-room-tab'
import { watchTabPicks, type TabPicks } from './bot-group-tab-picks'
import { refreshBotHostGroups } from './bot-group-list'
import { botTarget, callBotRpc } from './bot-hosts'
import { callBotGroupRpc } from './bot-group-rpc'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { blocksFolderWorkspaceActivation } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import {
  cancelPendingChatOpen,
  navigateInActiveChatOpen,
  watchChatOpenIntent
} from './agent-session/open/chat-open-intent'
import { activateAndRevealFolderWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import {
  findFolderWorkspaceOwner,
  getRuntimeEnvironmentIdForFolderWorkspace
} from './workspace/ownership/folder-workspace-runtime-owner'
import {
  isBotHomeOnlyHere,
  isFromOwnerRouting,
  raiseGroupRoomTab,
  routeGroupRoomToOwner
} from './workspace/ownership/route-bot-open'
import type { AppState } from '../store/types'
import { selectFrontTab } from '../store/slices/tabs/active-tab-selection'

export { BotGroupRoomUnavailableError } from './bot-group-room-open-error'
export { roomTab, roomTabIsElsewhere } from './bot-group-room-tab'

function showRoomTab(workspace: string, tabId: string): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(workspace, groupId)
  }
  state.activateTab(tabId, { worktreeId: workspace })
  state.setActiveTabType('agent-session', workspace)
}

/** The last thread shown here, unless it is the one in front, from where a pick goes to the room. */
function threadToRestore(state: AppState, group: BotGroup): ReturnType<typeof lastShownThread> {
  const last = lastShownThread(state, group)
  return last?.tab === selectFrontTab(state) ? null : last
}

/** The room `openBotGroup` would show, as Cmd+K names it; null where another window decides. */
export function roomOpenedByGroup(group: BotGroup): string | null {
  const thread = threadToRestore(useAppStore.getState(), group)
  return isBotHomeOnlyHere(group) ? paletteChatId(group.hostId, thread?.threadId ?? group.id) : null
}

/**
 * Restores the group's last local thread when returning, or opens the requested room. With no thread
 * asked for, a window elsewhere holding the home picks the room it last showed.
 */
export async function openBotGroup(group: BotGroup, threadId?: string): Promise<string | null> {
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  const state = useAppStore.getState()
  // Activation can change the remembered tab, so resolve the destination before opening the home.
  const front = threadId === undefined ? threadToRestore(state, group) : null
  const roomId = threadId ?? front?.threadId ?? group.id
  const current = front
    ? () => {
        const shown = lastShownThread(useAppStore.getState(), group)
        return shown?.tab.id === front.tab.id && shown.threadId === roomId
      }
    : undefined
  const label = botGroupRoomLabel(group, roomId === group.id ? undefined : roomId)
  const opened = await openRoom(group, roomId, label, { current, picked: threadId !== undefined })
  return opened ? roomId : null
}

/** A new thread in the group, opened in its own room tab beside the others. `beforeOpen` runs once
 *  the thread is there; its own navigation goes through `navigate`, so it does not cancel the open.
 *  `opens` is asked before the host and after that: false leaves the user where they are. */
export async function startBotGroupThread(
  group: BotGroup,
  beforeOpen?: (
    group: BotGroup,
    threadId: string,
    navigate: (action: () => void) => void
  ) => Promise<void>,
  opens: () => boolean = () => true
): Promise<void> {
  // Watched from before the host is asked: a person who moves on meanwhile keeps their place.
  // One who already has may be opening another chat, whose watch a new one would end.
  const intent = opens() ? watchChatOpenIntent() : null
  const picks = watchTabPicks()
  try {
    const workspace = folderWorkspaceKey(group.folderWorkspaceId)
    const environmentId = runtimeTargetEnvironmentId(botTarget(group))
    const openTab =
      environmentId !== null && serverLayoutApplyRoute(environmentId, workspace) === null
    const { group: saved, threadId } = await callBotGroupRpc(
      group,
      'bots.groups.newThread',
      openTab ? { groupId: group.id } : { groupId: group.id, openTab: false }
    )
    await beforeOpen?.(saved, threadId, intent?.navigate ?? ((action) => action()))
    await refreshBotHostGroups(group.hostId)
    const label = botGroupRoomLabel(saved, threadId)
    const current = () => intent !== null && opens() && !intent.moved()
    await openRoom(saved, threadId, label, { current, picked: true, picks })
  } finally {
    picks.stop()
    intent?.stop()
  }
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
  return openRoom(group, roomId, label, { current, signal, picked: true })
}

async function openRoom(
  group: BotGroup,
  roomId: string,
  label: string,
  // `picked`: the person chose this very room, so a window taking it opens no other.
  // `picks`: tab picks recorded since before this call; else they are recorded from here.
  request: { current?: () => boolean; signal?: AbortSignal; picked: boolean; picks?: TabPicks }
): Promise<boolean> {
  const { current, signal, picked } = request
  const picks = request.picks ?? watchTabPicks()
  // Read before the first await: the routed open's mark lasts only for its synchronous part.
  const fromOwnerRouting = isFromOwnerRouting()
  // On return, `current` checks only the remembered tab, so we still need to watch navigation.
  const intent = picked && current ? null : watchChatOpenIntent()
  const superseded = () =>
    current?.() === false || intent?.moved() === true || signal?.aborted === true
  try {
    const open = { fromOwnerRouting, superseded, signal, picked, picks }
    return await openRoomWhileCurrent(group, roomId, label, open)
  } finally {
    picks.stop()
    intent?.stop()
  }
}

async function openRoomWhileCurrent(
  group: BotGroup,
  roomId: string,
  label: string,
  open: {
    fromOwnerRouting: boolean
    superseded: () => boolean
    signal?: AbortSignal
    picked: boolean
    picks: TabPicks
  }
): Promise<boolean> {
  const { fromOwnerRouting, superseded, signal, picked, picks } = open
  const handOff = async (): Promise<boolean> => {
    const routed = fromOwnerRouting
      ? null
      : routeGroupRoomToOwner(group, picked ? roomId : undefined)
    if (routed && !(await waitForPromiseWithSignal(routed, signal))) {
      throw roomNotOpened()
    }
    return routed !== null
  }
  // The window holding the home reads the folders itself, so a lost server can't keep it down.
  if (!superseded() && (await handOff())) {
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
    if (!superseded()) {
      throw error
    }
  }
  if (superseded()) {
    return false
  }
  // The home may have moved to another window during the read.
  if (await handOff()) {
    return true
  }
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  let homeUp = false
  const bringHomeUp = (): void => {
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
    homeUp = true
  }
  const showHere = (tabId: () => string): true => {
    if (!homeUp) {
      bringHomeUp()
    }
    showRoomTab(workspace, tabId())
    return true
  }
  const before = useAppStore.getState()
  const existing = roomTab(before, group, roomId)
  if (existing) {
    return picks.pickedOtherThan(existing.id) ? false : showHere(() => existing.id)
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
  // Main answers after its disk write: with no other window to hold the room, the home comes up now.
  const leaveHome = isBotHomeOnlyHere(group)
    ? navigateInActiveChatOpen(() => bringHomeUpWithReturn(bringHomeUp))
    : null
  const firstGroupId =
    before.activeGroupIdByWorktree[workspace] ?? before.ensureWorktreeRootGroup(workspace)
  // Read again: a home's first group makes main's frame draw it, which can replace that group.
  const state = useAppStore.getState()
  const groupId = state.activeGroupIdByWorktree[workspace] ?? firstGroupId
  if (!groupId) {
    return showHere(drawHere)
  }
  // Otherwise the home waits for main: only it knows when another window shows the room.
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
  const shownId = await waitForPromiseWithSignal(
    new Promise<string | null>((resolve) => afterPendingTab(tabId, resolve)),
    signal
  )
  if (superseded() || picks.pickedOtherThan(tabId, shownId)) {
    return false
  }
  if (shownId === null) {
    navigateInActiveChatOpen(() => leaveHome?.())
    throw roomNotOpened()
  }
  const drawn = useAppStore.getState().getTab(shownId) !== null
  const raised = drawn ? null : raiseGroupRoomTab(group, shownId)
  if (!raised) {
    return showHere(() => shownId)
  }
  if (!(await waitForPromiseWithSignal(raised, signal))) {
    throw roomNotOpened()
  }
  return true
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

/** Deletes one thread on its host, closes any open tab for it, and lands on the main room if none remain. */
export async function deleteBotGroupThread(group: BotGroup, threadId: string): Promise<BotGroup> {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const before = useAppStore.getState()
  const wasActiveRoom = selectActiveBotGroupRoomId(before) === threadId
  const intent = wasActiveRoom ? watchChatOpenIntent() : null
  const picks = wasActiveRoom ? watchTabPicks() : null
  try {
    const { group: updated } = await callBotGroupRpc(group, 'bots.groups.deleteThread', {
      groupId: group.id,
      threadId
    })
    await refreshBotHostGroups(group.hostId).catch(console.error)
    const afterRefresh = useAppStore.getState()
    const remainingOtherTabs = (afterRefresh.unifiedTabsByWorktree[workspace] ?? []).filter(
      (tab) => !(tab.contentType === 'room' && tab.entityId === threadId)
    )
    const stillHere = (): boolean => {
      if (!intent || intent.moved()) {
        return false
      }
      const current = useAppStore.getState()
      return current.activeView === 'terminal' && current.activeWorktreeId === workspace
    }
    if (
      wasActiveRoom &&
      remainingOtherTabs.length === 0 &&
      !picks?.pickedOtherThan(null) &&
      stillHere()
    ) {
      const label = botGroupRoomLabel(updated, undefined)
      try {
        await openRoom(updated, updated.id, label, {
          current: stillHere,
          picked: true,
          picks: picks ?? undefined
        })
      } catch (error) {
        if (stillHere()) {
          const unavailable = error instanceof BotGroupRoomUnavailableError ? error : null
          if (!unavailable?.userNotified) {
            const title = translate(
              'bots.groups.deleteThreadOpenMainFailed',
              'Thread deleted, but Orca couldn’t open {{name}}.',
              { name: updated.name }
            )
            const generic = translate('bots.errors.generic', 'Something went wrong. Try again.')
            if (unavailable && unavailable.message !== generic) {
              toast.error(title, { description: unavailable.message })
            } else {
              toast.error(title)
            }
          }
        }
      }
    }
    const state = useAppStore.getState()
    const openThreadTabs = (state.unifiedTabsByWorktree[workspace] ?? []).filter(
      (tab) => tab.contentType === 'room' && tab.entityId === threadId
    )
    for (const tab of openThreadTabs) {
      state.closeUnifiedTab(tab.id, { pinConfirmed: true })
    }
    return updated
  } finally {
    picks?.stop()
    intent?.stop()
  }
}
