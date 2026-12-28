import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { showOpenRequestFailedToast } from '@/lib/open-request-failure-toast'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { routeWorkspaceSelectionToOwner } from '@/lib/workspace/ownership/window-ownership-client'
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
  const bot = await resolveTargetBot(request)
  const home = request.homeWorkspaceKey
  if (!bot || cancelled() || folderWorkspaceKey(bot.folderWorkspaceId) !== home) {
    return false
  }
  if (target.kind === 'chat') {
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
  if (cancelled()) {
    return false
  }
  if (
    host !== LOCAL_EXECUTION_HOST_ID &&
    target.kind === 'item' &&
    request.itemOpenOrder !== undefined
  ) {
    // The owner can change before this window learns about it. Only main can confirm the click.
    const result = await window.api.ownership?.openBot?.(request).catch(() => null)
    // Selecting Home must not displace another question. A stale snapshot may not route at all.
    if (
      !result?.ok &&
      !cancelled() &&
      (result?.occupied || !routeWorkspaceSelectionToOwner(home, host))
    ) {
      showOpenRequestFailedToast()
    }
    if (!result?.stillOwner) {
      return result?.ok ?? false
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
