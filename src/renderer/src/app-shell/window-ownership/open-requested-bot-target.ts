import { confirmRoutedBotChat } from './confirm-routed-bot-chat'
import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { routeBotOpen, runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import {
  hasWindowOwnershipSnapshotHydrated,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { fetchBotHomeFolders } from '../ipc-events/bot-link-open'
import { openRoutedGroupRoom } from './routed-group-room-open'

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
  signal?: AbortSignal,
  openPage = openBotHome,
  moved?: () => boolean
): Promise<boolean> {
  const { target } = request
  if (target.kind === 'groupRoom') {
    return openRoutedGroupRoom(request, target.roomId, signal)
  }
  const cancelled = () => signal?.aborted || moved?.()
  const startedAt = Date.now()
  const bot = await resolveTargetBot(request)
  const home = request.homeWorkspaceKey
  if (!bot || cancelled() || folderWorkspaceKey(bot.folderWorkspaceId) !== home) {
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
    // Trust main during boot, but follow a home that moves while its folder is loading.
    const owner = hasWindowOwnershipSnapshotHydrated()
      ? ownerWindowKeyOfWorkspace(home, host)
      : null
    await fetchBotHomeFolders(bot).catch(() => {})
    if (
      target.kind === 'item' &&
      !request.reviewId &&
      !cancelled() &&
      hasWindowOwnershipSnapshotHydrated() &&
      owner !== ownerWindowKeyOfWorkspace(home, host) &&
      routeBotOpen(bot, { ...target, forwardedClickAt: target.forwardedClickAt ?? startedAt })
    ) {
      return true
    }
  }
  const needsYou =
    target.kind === 'needsYou' ? await import('@/components/bots/needs-you/BotHoverNeedsYou') : null
  if (cancelled()) {
    return false
  }
  const follow =
    target.kind === 'item' && target.followChat
      ? beginItemChatFollow(bot, target.uid, true)
      : undefined
  if (!runFromOwnerRouting(() => openPage(bot))) {
    follow?.cancel()
    return false
  }
  runFromOwnerRouting(() =>
    target.kind === 'item'
      ? openBotItem(bot, target.uid, undefined, follow)
      : needsYou?.revealBotHome(bot)
  )
  return true
}
