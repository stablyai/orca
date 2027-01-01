import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { beginItemChatFollow } from '@/components/bots/items/opening/bot-item-beside-chat-open'
import { openBotItem } from '@/components/bots/items/opening/bot-item-open'
import { openBotHome, readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { showOpenRequestFailedToast } from '@/lib/open-request-failure-toast'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { routeWorkspaceSelectionToOwner } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { botWishIdOf } from '#shared/bots/wishes/bot-wish-card'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
  const { target, homeWorkspaceKey: home, hostId: host } = request
  if (target.kind === 'groupRoom') {
    return openRoutedGroupRoom(request, target.roomId, signal)
  }
  const cancelled = () => signal?.aborted || moved?.()
  const wish = target.kind === 'item' && !request.reviewId && botWishIdOf(target.uid)
  const match = await resolveTargetBot(request)
  const bot = match && folderWorkspaceKey(match.folderWorkspaceId) === home ? match : null
  if (cancelled() || (!bot && !wish)) {
    return false
  }
  if (target.kind === 'chat' && bot) {
    return runFromOwnerRouting(() => openReviewedBotChat(bot, target.sessionId, signal))
  }
  if (target.kind !== 'needsYou' && target.kind !== 'item') {
    return false
  }
  const state = useAppStore.getState()
  if (bot && host !== LOCAL_EXECUTION_HOST_ID && !state.getKnownWorktreeById(home, host)) {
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
    // Confirm even a missing wish. Home may have moved or received a newer click during lookup.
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
  const unavailable = () => {
    if (wish && !cancelled()) {
      showOpenRequestFailedToast()
    }
    return false
  }
  if (!bot) {
    return unavailable()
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
  let notified = false
  if (!runFromOwnerRouting(() => openPage(bot, () => void (notified = true)))) {
    follow?.cancel()
    return notified ? false : unavailable()
  }
  runFromOwnerRouting(() =>
    target.kind === 'item'
      ? openBotItem(bot, target.uid, undefined, follow)
      : needsYou?.revealBotHome(bot)
  )
  return true
}
