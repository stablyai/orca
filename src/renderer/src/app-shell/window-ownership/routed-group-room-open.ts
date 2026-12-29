import { toast } from 'sonner'
import { botErrorText } from '@/components/bots/core/bot-presentation'
import {
  rememberGroupSource,
  revealOpenGroupSource
} from '@/components/bots/groups/bot-group-artifact-source'
import { translate } from '@/i18n/i18n'
import {
  botThreadOpenRevision,
  cancelPendingBotThreadOpen
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { BotGroupRoomUnavailableError, openBotGroupRoom } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { readBotGroupsForOpen, refreshBotHostGroups } from '@/lib/bot-group-list'
import { roomNotOpened } from '@/lib/bot-group-room-open-error'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { lastShownThread } from '@/lib/bot-group-room-tab'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { teammateViewRevision } from '@/runtime/teammate-view/teammate-view-owner'
import { useAppStore } from '@/store/index'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { findBotGroupRoom } from '#shared/bots/groups/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotOpenRequest, GroupRoomSource } from '#shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { selectRevealedTabInWorktree } from './window-ownership-tab-reveal'

/** A split window already has the tab. Selecting it needn't wait for either host catalog. */
function selectSourceTab(
  request: BotOpenRequest,
  roomId: string,
  source: GroupRoomSource,
  room: ReturnType<typeof findBotGroupRoom>
): boolean | undefined {
  const { homeWorkspaceKey, hostId, botId } = request
  const state = useAppStore.getState()
  if (
    state.activeWorkspaceExecutionHostId != null &&
    state.activeWorkspaceExecutionHostId !== hostId
  ) {
    throw roomNotOpened()
  }
  const tab = source.tabId && state.getTab(source.tabId)
  if (!tab) {
    return undefined
  }
  if (
    tab.contentType !== 'room' ||
    tab.worktreeId !== homeWorkspaceKey ||
    tab.entityId !== roomId ||
    (tab.executionHostId ?? state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) !==
      hostId ||
    !isTabOwnedByThisWindow(homeWorkspaceKey, tab.id, hostId) ||
    (room &&
      (room.group.id !== botId ||
        folderWorkspaceKey(room.group.folderWorkspaceId) !== homeWorkspaceKey))
  ) {
    throw roomNotOpened()
  }
  selectRevealedTabInWorktree(homeWorkspaceKey, tab.id)
  if (selectFrontTab(useAppStore.getState())?.id !== tab.id) {
    return false
  }
  rememberGroupSource(
    { tabId: tab.id, worktreeId: homeWorkspaceKey },
    { hostId, id: botId },
    roomId,
    source
  )
  if (!room) {
    void readBotGroupsForOpen(hostId)
  }
  return true
}

/** Opens the group room another window routed here, or with none named the one this window last showed,
 *  never sending it back; false when something newer came first. */
export async function openRoutedGroupRoom(
  request: BotOpenRequest,
  roomId: string | undefined,
  signal?: AbortSignal
): Promise<boolean> {
  cancelPendingBotThreadOpen()
  const links = botThreadOpenRevision()
  // Entering or leaving a teammate's workspace records no visit, and no restore does either.
  const views = teammateViewRevision()
  // A window main just opened takes this at boot: watch only afterwards, so its session restore is no navigation.
  // A workspace the person picks during that wait keeps them there; the restore records no visit.
  let movedOn = false
  let previous = useAppStore.getState()
  const stopWatching = subscribeAppStoreKeys(
    ['worktreeNavHistory', 'worktreeNavHistoryIndex', 'startupSessionHydrated'],
    () => {
      const state = useAppStore.getState()
      const front = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
      movedOn ||=
        previous.startupSessionHydrated &&
        front !== request.homeWorkspaceKey &&
        front !== previous.worktreeNavHistory[previous.worktreeNavHistoryIndex]
      previous = state
    }
  )
  const ready = await waitForWorkspaceSessionReady()
  stopWatching()
  if (
    signal?.aborted ||
    movedOn ||
    teammateViewRevision() !== views ||
    botThreadOpenRevision() !== links
  ) {
    return false
  }
  const intent = watchChatOpenIntent()
  try {
    const find = () => {
      const groups = readBotGroupsOnHost(request.hostId) ?? []
      const room = findBotGroupRoom(groups, roomId ?? request.botId)
      const last =
        room && roomId === undefined && lastShownThread(useAppStore.getState(), room.group)
      return last ? { group: room.group, threadId: last.threadId } : room
    }
    const source = request.target.kind === 'groupRoom' ? request.target.source : undefined
    const state = useAppStore.getState()
    if (
      ready &&
      source?.tabId &&
      roomId &&
      state.activeView === 'terminal' &&
      (state.activeWorkspaceKey ?? state.activeWorktreeId) === request.homeWorkspaceKey
    ) {
      const selected = selectSourceTab(request, roomId, source, find())
      // Only a vanished tab can fall back. A dispatched reveal may still be pending.
      if (selected !== undefined) {
        return selected
      }
    }
    if (ready && !find()) {
      await refreshBotHostGroups(request.hostId)
    }
    const room = find()
    if (signal?.aborted || intent.moved()) {
      return false
    }
    if (
      !ready ||
      !room ||
      room.group.id !== request.botId ||
      folderWorkspaceKey(room.group.folderWorkspaceId) !== request.homeWorkspaceKey
    ) {
      throw new Error(translate('bots.errors.generic', 'Something went wrong. Try again.'))
    }
    const label = botGroupRoomLabel(room.group, room.threadId)
    const current = () => !intent.moved()
    const destination = room.threadId ?? room.group.id
    const opened = await runFromOwnerRouting(() =>
      openBotGroupRoom(room.group, destination, label, current, signal, source)
    )
    if (opened && source) {
      revealOpenGroupSource(room.group, destination, source)
    }
    return opened
  } finally {
    intent.stop()
  }
}

/** The same open for a person in the sending window, which only learns that main delivered it. */
export async function showRoutedGroupRoom(request: BotOpenRequest, roomId?: string): Promise<void> {
  try {
    await openRoutedGroupRoom(request, roomId)
  } catch (error) {
    if (!(error instanceof BotGroupRoomUnavailableError && error.userNotified)) {
      toast.error(botErrorText(error))
    }
  }
}
