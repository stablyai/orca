import { confirmRoutedBotChat } from './confirm-routed-bot-chat'
import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { openBotGroupRoom } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store/index'
import { findBotGroupRoom } from '../../../../shared/bots/groups/bot-group'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { fetchBotHomeFolders } from '../ipc-events/bot-link-open'

/** The bot a request names, asking its computer again when this window has not listed it. */
export async function resolveTargetBot(request: BotOpenRequest) {
  const find = () => readHostBots(request.hostId).find((entry) => entry.id === request.botId)
  const existing = find()
  if (existing) {
    return existing
  }
  await refreshBotHost(request.hostId).catch(() => {})
  return find() ?? null
}

/** Opens the room, chat, item or question a request names; false if it is gone or the person moved on. */
export async function openRequestedBotTarget(
  request: BotOpenRequest,
  signal?: AbortSignal
): Promise<boolean> {
  const { target } = request
  if (target.kind === 'groupRoom') {
    cancelPendingBotThreadOpen()
    const intent = watchChatOpenIntent()
    try {
      const find = () => findBotGroupRoom(readBotGroupsOnHost(request.hostId) ?? [], target.roomId)
      if (!find()) {
        await refreshBotHostGroups(request.hostId)
      }
      const room = find()
      if (
        !room ||
        room.group.id !== request.botId ||
        folderWorkspaceKey(room.group.folderWorkspaceId) !== request.homeWorkspaceKey ||
        signal?.aborted ||
        intent.moved()
      ) {
        return false
      }
      const label = botGroupRoomLabel(room.group, room.threadId)
      const current = () => !intent.moved()
      return await openBotGroupRoom(room.group, target.roomId, label, current, signal, 'shown')
    } finally {
      intent.stop()
    }
  }
  const bot = await resolveTargetBot(request)
  const home = request.homeWorkspaceKey
  if (!bot || signal?.aborted || folderWorkspaceKey(bot.folderWorkspaceId) !== home) {
    return false
  }
  if (target.kind === 'chat') {
    if (target.confirmActivation) {
      return confirmRoutedBotChat(bot, home, target, signal)
    }
    return runFromOwnerRouting(() => openReviewedBotChat(bot, target.sessionId, signal))
  }
  if (target.kind !== 'needsYou' && target.kind !== 'item') {
    return false
  }
  const host = bot.hostId
  const state = useAppStore.getState()
  if (host !== LOCAL_EXECUTION_HOST_ID && !state.getKnownWorktreeById(home, host)) {
    await fetchBotHomeFolders(bot).catch(() => {})
  }
  const reveal =
    target.kind === 'item'
      ? () => openBotItem(bot, target.uid)
      : (await import('@/components/bots/needs-you/BotHoverNeedsYou')).revealBotHome
  if (signal?.aborted || !runFromOwnerRouting(() => openBotHome(bot))) {
    return false
  }
  runFromOwnerRouting(reveal)
  return true
}
