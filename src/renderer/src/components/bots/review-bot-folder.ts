import { openBotHomeTab, openBotWorkspace } from '@/lib/bot-catalog'
import { openBotAutomation } from './bot-automation-open'
import { openBotGroupRoom } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { BotOpenTarget } from '../../../../shared/window-ownership/bot-open-request'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import type { FolderReview } from './bot-folder-attention'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { currentBotNeedsYouItems } from '../activity/inbox/use-bot-needs-you-items'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import { botRefKey, botTarget, callBotRpc } from '@/lib/bot-hosts'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotPairedServerAsk
} from '@/lib/bot-catalog-snapshot'
import { botItemActivityAt, isBotItemSnoozed } from '../../../../shared/bots/bot-items'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import type { Bot } from '../../../../shared/bot-types'
import { revealBotHome } from './BotHoverNeedsYou'
import { openBotItem } from './items/bot-item-open'
import { openBotChatTab, markSeen } from './bot-session-open'
import { botWorkerRowOpener } from './bot-worker-open'
import { readPublishedBotNeedsYou } from './bot-needs-you-published'
import { readBotNow } from './use-bot-now'

// Load individual decisions only on demand. The sidebar normally needs just the catalog counts.
async function pendingItems(bot: Bot, signal: AbortSignal) {
  if (readBotHostState(bot.hostId) !== 'live' || !readBotItemsNeedingOwner(bot)) {
    return []
  }
  const { items } =
    currentBotNeedsYouItems(bot) ??
    (await callBotRpc<BotItemsListRead>(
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

function deliver(
  owner: Parameters<typeof routeBotOpen>[0],
  target: BotOpenTarget,
  signal: AbortSignal,
  local: () => Promise<boolean>
) {
  signal.throwIfAborted()
  const result = Promise.withResolvers<boolean>()
  return routeBotOpen(owner, target, result.resolve)
    ? waitForPromiseWithSignal(result.promise, signal)
    : local()
}

async function openPanel(bot: Bot, signal: AbortSignal, uid?: string) {
  return deliver(bot, uid ? { kind: 'item', uid } : { kind: 'needsYou' }, signal, async () => {
    if (
      isSharedBotPlaceholder(bot) ||
      !(await openBotWorkspace(bot, { current: () => !signal.aborted })) ||
      signal.aborted
    ) {
      return false
    }
    if (uid) {
      openBotItem(bot, uid)
    } else {
      revealBotHome()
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
    if (!bot.chatSessionId) {
      return openBotHomeTab(bot, { current: () => !signal.aborted })
    }
    return deliver(bot, { kind: 'chat', sessionId: bot.chatSessionId }, signal, () =>
      openBotHomeTab(bot, { current: () => !signal.aborted })
    )
  }
  if (need?.kind === 'session' && need.row.kind === 'worker') {
    const open = botWorkerRowOpener(need.row, botTarget(bot))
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
    return deliver(bot, { kind: 'chat', sessionId }, signal, async () => {
      const opened = await openBotChatTab(bot, sessionId)
      if (opened && !signal.aborted) {
        void markSeen(bot, [sessionId])
      }
      return opened
    })
  }
  if (need?.kind === 'session' && need.row.kind === 'run') {
    openBotAutomation(bot.hostId, need.row.automationId, need.row.runId)
    return true
  }
  return openPanel(bot, signal)
}

type Decision = { key: string; open: () => Promise<boolean> }

export async function folderDecisions(
  { bots, permissions, rooms }: FolderReview,
  view: AppStateView,
  signal: AbortSignal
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
    if (
      missingAsk ||
      publishedAsks > needs.length ||
      (!needs.length && permissions.has(key)) ||
      (results[i] !== null && !results[i]?.length && itemCount > 0)
    ) {
      decisions.push({ key, open: () => openNeed(bot, undefined, signal) })
    }
    return decisions
  })
  const { agentStatusByPaneKey } = view.getState()
  const now = Date.now()
  const chats = rooms
    .filter(
      ({ group, members }) =>
        readBotHostState(group.hostId) === 'live' &&
        botGroupStatus({ members }, agentStatusByPaneKey, now) === 'permission'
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
    live.length !== bots.length ||
    results.some((result, i) => result === null || readBotHostState(live[i]!.hostId) !== 'live') ||
    rooms.some(({ group }) => readBotHostState(group.hostId) !== 'live')
  return { decisions, incomplete }
}
