import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { readBotChats } from '../chat-tree/use-bot-chat-tree'
import { openBotChat, openBotHomeTab, openBotWorkspace } from '@/lib/bot-catalog'
import { openBotAutomation } from '../automations/bot-automation-open'
import { openBotGroupRoom } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { movedRoomFeed, readBotRoomStatus } from '../home-chat/bot-feed-home-status'
import type { FolderReview } from '../folders/bot-folder-attention'
import { isBotHomeTabOwnedLocally } from '@/lib/workspace/ownership/route-bot-open'
import { deliver } from '@/lib/workspace/ownership/review-bot-open'
import { currentBotNeedsYouItems } from '@/components/bots/hosts/use-bot-needs-you-items'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotPairedServerAsk
} from '@/lib/bot-catalog-snapshot'
import { botItemActivityAt, isBotItemSnoozed } from '#shared/bots/items/bot-items'
import type { Bot } from '#shared/bot-types'
import { revealBotHome } from '../needs-you/BotHoverNeedsYou'
import { beginItemChatFollow } from '../items/opening/bot-item-beside-chat-open'
import { openBotItem } from '../items/opening/bot-item-open'
import { openReviewedBotChat } from '../chats/bot-session-open'
import { botWorkerRowOpener } from '../work/bot-worker-open'
import { readPublishedBotNeedsYou } from '../needs-you/bot-needs-you-published'
import { readBotNow } from '../needs-you/use-bot-now'

// Load individual decisions only on demand. The sidebar normally needs just the catalog counts.
async function pendingItems(bot: Bot, signal: AbortSignal) {
  if (readBotHostState(bot.hostId) !== 'live' || !readBotItemsNeedingOwner(bot)) {
    return []
  }
  const { items } =
    currentBotNeedsYouItems(bot) ??
    (await callBotRpc(
      bot,
      'bots.items.owner.list',
      {
        botId: bot.id,
        summary: true,
        needsYouOnly: true
      },
      { signal, abortableLocal: true }
    ))
  signal.throwIfAborted()
  const now = Date.now()
  return items
    .filter((item) => item.status === 'needs_you' && !isBotItemSnoozed(item, now))
    .map((item) => ({ bot, uid: item.uid, at: botItemActivityAt(item, now) }))
}

async function openPanel(bot: Bot, signal: AbortSignal, uid?: string) {
  const target = uid
    ? ({ kind: 'item', uid, followChat: true } as const)
    : ({ kind: 'needsYou' } as const)
  return deliver(bot, target, signal, async () => {
    const follow = uid ? beginItemChatFollow(bot, uid, true) : undefined
    if (
      isSharedBotPlaceholder(bot) ||
      !(await openBotWorkspace(bot, { current: () => !signal.aborted })) ||
      signal.aborted
    ) {
      follow?.cancel()
      return false
    }
    if (uid) {
      openBotItem(bot, uid, undefined, follow)
    } else {
      revealBotHome(bot)
    }
    return true
  })
}

async function openNeed(
  bot: Bot,
  need: ReturnType<typeof readBotNow>['ownNeeds'][number] | undefined,
  signal: AbortSignal
) {
  if (need?.kind === 'chat') {
    const home = () => openBotHomeTab(bot, { current: () => !signal.aborted })
    if (isBotHomeTabOwnedLocally(bot)) {
      return home()
    }
    const sessionId = bot.chatSessionId ?? (await openBotChat(bot))
    return deliver(bot, { kind: 'chat', sessionId }, signal, home)
  }
  if (need?.kind === 'session' && need.row.kind === 'worker') {
    const open = botWorkerRowOpener(need.row, bot, signal)
    if (open) {
      return open()
    }
  }
  const sessionId =
    need?.kind === 'side-chat'
      ? need.sessionId
      : need?.kind === 'session' && need.row.kind !== 'worker'
        ? need.row.sessionId
        : null
  if (sessionId) {
    return deliver(bot, { kind: 'chat', sessionId }, signal, () =>
      openReviewedBotChat(bot, sessionId, signal)
    )
  }
  if (need?.kind === 'session' && need.row.kind === 'run') {
    openBotAutomation(bot.hostId, need.row.automationId, need.row.runId)
    return true
  }
  return openPanel(bot, signal)
}

function coversWaitingPanes(
  bot: Bot,
  needs: ReturnType<typeof readBotNow>['ownNeeds'],
  panes: readonly (string | null)[]
): boolean {
  const targets = new Set<string>()
  const sessions = new Map(readBotChats(bot).map((chat) => [chat.chatId, chat.liveSessionId]))
  for (const need of needs) {
    if (need.kind === 'session' && need.row.kind === 'worker') {
      if (need.row.paneKey) {
        targets.add(need.row.paneKey)
      }
      continue
    }
    const sessionId =
      need.kind === 'chat'
        ? bot.chatSessionId
        : need.kind === 'side-chat'
          ? need.sessionId
          : need.kind === 'session' && need.row.kind !== 'worker'
            ? need.row.sessionId
            : null
    if (sessionId) {
      targets.add(chatPaneKey(sessions.get(sessionId) ?? sessionId))
    }
  }
  return panes.every((pane) => pane !== null && targets.delete(pane))
}

type Decision = { key: string; open: () => Promise<boolean> }

export async function folderDecisions(
  { bots, permissions, rooms }: FolderReview,
  view: AppStateView,
  signal: AbortSignal,
  singleBot = false
) {
  const live = bots.filter((bot) => readBotHostState(bot.hostId) === 'live')
  const results = await mapWithConcurrency(live, 4, async (bot) => {
    signal.throwIfAborted()
    return pendingItems(bot, signal).catch(() => null)
  })
  signal.throwIfAborted()
  const items = results
    .flatMap((result) => result ?? [])
    .filter(({ bot }) => readBotHostState(bot.hostId) === 'live' && readBotItemsNeedingOwner(bot))
    .sort((a, b) => a.at - b.at)
    .map(({ bot, uid }) => ({
      key: JSON.stringify([botRefKey(bot), 'item', uid]),
      open: () => openPanel(bot, signal, uid)
    }))
  let unmatchedPermissions = false
  const asks = live.flatMap((bot, i) => {
    if (readBotHostState(bot.hostId) !== 'live') {
      return []
    }
    const needs = readBotNow(bot, view).ownNeeds
    const decisions = needs.map((need) => ({
      key: JSON.stringify([botRefKey(bot), 'need', need.key]),
      open: () => openNeed(bot, need, signal)
    }))
    // A host can report an ask before the chat cache is warm, even alongside items.
    const key = botRefKey(bot)
    const itemCount = readBotItemsNeedingOwner(bot) ?? 0
    const publishedAsks = (readPublishedBotNeedsYou(key) ?? 0) - itemCount
    const missingAsk = readBotPairedServerAsk(bot) && !needs.some((n) => n.kind === 'paired-ask')
    const panes = permissions.get(key)
    const missingPermission = !!panes && !coversWaitingPanes(bot, needs, panes)
    unmatchedPermissions ||= missingPermission
    if (
      missingAsk ||
      publishedAsks > needs.length ||
      missingPermission ||
      // In a folder, a bot whose items cannot load must not stop the other bots' decisions.
      ((singleBot || results[i] !== null) && !results[i]?.length && itemCount > 0)
    ) {
      decisions.push({ key, open: () => openNeed(bot, undefined, signal) })
    }
    return decisions
  })
  const { agentStatusByPaneKey } = view.getState()
  const chats = rooms
    .filter(
      ({ group, members }) =>
        readBotHostState(group.hostId) === 'live' &&
        readBotRoomStatus(movedRoomFeed(group), members, agentStatusByPaneKey) === 'permission'
    )
    .map(({ group, threadId }) => ({
      key: JSON.stringify([botRefKey(group), 'room', threadId]),
      open: () => {
        const roomId = threadId ?? group.id
        return deliver(group, { kind: 'groupRoom', roomId }, signal, () => {
          cancelPendingBotThreadOpen()
          cancelPendingChatOpen()
          return openBotGroupRoom(
            group,
            roomId,
            botGroupRoomLabel(group, threadId),
            () => !signal.aborted,
            signal
          )
        })
      }
    }))
  const all: Decision[] = [...items, ...asks, ...chats]
  const decisions = [...new Map(all.map((d) => [d.key, d])).values()]
  const incomplete =
    unmatchedPermissions ||
    live.length !== bots.length ||
    results.some((result, i) => result === null || readBotHostState(live[i]!.hostId) !== 'live') ||
    rooms.some(({ group }) => readBotHostState(group.hostId) !== 'live')
  return { decisions, incomplete }
}
