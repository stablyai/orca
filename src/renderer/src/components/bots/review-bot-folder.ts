import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotAutomation } from './bot-automation-open'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { getSidebarWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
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
import { openBotFromSidebar, openBotHomePanelFromSidebar } from './BotRow'
import { openBotItem } from './items/bot-item-open'
import { openBotSession } from './bot-session-open'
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
    .map((item) => ({ bot, item, at: botItemActivityAt(item, now) }))
}

async function openNeed(
  bot: Bot,
  need: ReturnType<typeof readBotNow>['ownNeeds'][number] | undefined,
  onOpen: () => void
) {
  if (need?.kind === 'chat') {
    if (await openBotHomeTab(bot)) {
      onOpen()
    }
    return
  }
  if (need?.kind === 'side-chat') {
    openBotSession(bot, need.sessionId)
    onOpen()
    return
  }
  if (need?.kind === 'session') {
    const row = need.row
    if (row.kind === 'worker') {
      const open = botWorkerRowOpener(row, botTarget(bot))
      if (open) {
        open()
        onOpen()
        return
      }
    } else if (row.sessionId) {
      openBotSession(bot, row.sessionId)
      onOpen()
      return
    } else if (row.kind === 'run') {
      openBotAutomation(bot.hostId, row.automationId, row.runId)
      onOpen()
      return
    }
  }
  openBotHomePanelFromSidebar(bot, onOpen)
}

type Decision = { key: string; open: () => void | Promise<void> }

export async function folderDecisions(
  { bots, permissions, rooms }: FolderReview,
  view: AppStateView,
  onOpen: () => void,
  signal: AbortSignal
): Promise<Decision[]> {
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
    .map(({ bot, item }) => ({
      key: JSON.stringify([botRefKey(bot), 'item', item.uid]),
      open: () => {
        if (routeBotOpen(bot, { kind: 'item', uid: item.uid })) {
          return
        }
        openBotFromSidebar(bot, () => {
          onOpen()
          openBotItem(bot, item.uid)
        })
      }
    }))
  const asks = live.flatMap((bot, i) => {
    if (readBotHostState(bot.hostId) !== 'live') {
      return []
    }
    const needs = readBotNow(bot, view).ownNeeds
    const decisions = needs.map((need) => ({
      key: JSON.stringify([botRefKey(bot), 'need', need.key]),
      open: () => openNeed(bot, need, onOpen)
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
      (!results[i]?.length && itemCount > 0)
    ) {
      decisions.push({ key, open: () => openNeed(bot, undefined, onOpen) })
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
      open: async () => {
        const owner = getSidebarWorkspaceMarkerWindowKey(
          folderWorkspaceKey(group.folderWorkspaceId),
          group.hostId
        )
        if (owner) {
          await focusWindowByKey(owner)
          return
        }
        await openBotGroup(group, threadId)
        onOpen()
      }
    }))
  const decisions: Decision[] = [...items, ...asks, ...chats]
  return [...new Map(decisions.map((d) => [d.key, d])).values()]
}
