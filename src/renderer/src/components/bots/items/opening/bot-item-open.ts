// Opening an item, or the list itself, from outside the panel (a chat's item chip, a bot row's Review):
// that bot's Items tab shows it. The ask names its bot and is taken once, by that bot's panel, however often panels remount.
import { useEffect, useSyncExternalStore } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { openBotHome, readBots, refreshBotHost } from '@/lib/bot-catalog'
import { sayBotItemNotOpened, type BotItemNumberOpen } from '@/lib/bot-link-open-feedback'
import {
  cancelPendingBotItemOpen,
  runBotThreadOpen
} from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { beginLinkOpenRequest, subscribeLinkOpenRequests } from '@/lib/links/link-open-request'
import { withBotThreadOpenNavigation } from '@/lib/agent-session/open/bot-thread-open-navigation'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { routeBotOpen, runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { botItemPanel } from '#shared/bots/items/bot-item-number-panel'
import { createListenerSet } from '#shared/collections/listener-set'
import type { ItemChatFollow } from './bot-item-beside-chat-open'
import { seedBotItemView } from '../use-bot-item-view'

export type BotItemOpenRequest = {
  bot: string
  /** Null asks for the list, closing whatever item is open over it. */
  uid: string | null
  ownerBotId?: string
  follow?: ItemChatFollow
}

let request: BotItemOpenRequest | null = null
const listeners = createListenerSet()

function askPanel(next: BotItemOpenRequest): void {
  request?.follow?.cancel()
  request = next
  useAppStore.getState().setRightSidebarTab('bot-activity')
  useAppStore.getState().setRightSidebarOpen(true)
  listeners.notify()
}

/** The open bot page's panel shows its Items list, where Needs you leads. */
export function openBotItemList(bot: BotRef): void {
  askPanel({ bot: botRefKey(bot), uid: null })
}

export function openBotItem(
  bot: BotRef,
  uid: string,
  ownerBotId?: string,
  follow?: ItemChatFollow
): void {
  const targetBot = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
  if (targetBot && routeBotOpen(targetBot, { kind: 'item', uid })) {
    follow?.cancel()
    return
  }
  askPanel({ bot: botRefKey(bot), uid, ownerBotId, follow })
}

/** A chat's item chip: the Items panel of the chat's home, a bot's or a group's, opens the item. */
export function openBotItemInHome(uid: string, ownerBotId?: string): void {
  const { activeWorktreeId: workspaceId, activeWorkspaceExecutionHostId: hostId } =
    useAppStore.getState()
  const home =
    findBotByWorkspace(readBots(), workspaceId, hostId ?? undefined) ??
    botOfHomeWorkspace(readBotGroups(), workspaceId)
  if (home) {
    openBotItem(home, uid, ownerBotId)
  }
}

/** The chat an item link is in: a bot's, or a group's room. */
export type BotItemLinkHome = { bot: BotRef; group: false } | { bot: BotGroup; group: true }

/**
 * An agent's link to its tracked work (`item:<n>`): the item with that number on `home`'s computer,
 * shown in the panel botItemPanel picks. `openPage` shows a bot's page first where that panel is
 * another bot's (`always`: every time, as a link opened from outside does).
 */
export async function openBotItemNumber(
  home: BotItemLinkHome,
  number: number,
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal; fromOwnerRouting?: boolean } = {}
): Promise<BotItemNumberOpen> {
  if (!options.fromOwnerRouting && !home.group) {
    const homeBot = readHostBots(home.bot.hostId).find((entry) => entry.id === home.bot.id)
    if (
      homeBot &&
      routeBotOpen(homeBot, { kind: 'itemNumber', number, preferPanel: !options.always })
    ) {
      return 'opened'
    }
  }
  const shown = await callBotRpc<'bots.items.owner.show', { item: object }>(
    home.bot,
    'bots.items.owner.show',
    {
      item: String(number),
      newest: true,
      ...(home.group ? {} : { saidBy: home.bot.id }),
      // A teammate's call must name the shared bot; an owner's item may be another bot's.
      ...(isSharedBotHost(home.bot.hostId) ? { botId: home.bot.id } : {})
    }
  ).catch((error: unknown) =>
    error instanceof RuntimeRpcCallError && error.code === 'not_found' ? null : undefined
  )
  if (options.signal?.aborted) {
    return 'cancelled'
  }
  if (shown === undefined) {
    return 'unreachable'
  }
  if (!shown) {
    return 'missing'
  }
  const ownerId = shown.item.owner.botId
  const place = {
    bot: home.bot,
    memberIds: home.group ? home.bot.members.map((member) => member.botId) : null
  }
  const pickPanel = () => botItemPanel(place, ownerId, readHostBots(home.bot.hostId))
  let target = pickPanel()
  if (!target) {
    await refreshBotHost(home.bot.hostId)
    if (options.signal?.aborted) {
      return 'cancelled'
    }
    target = pickPanel()
  }
  if (!target) {
    return 'missing'
  }
  const isSameHomeBot = target.panel.hostId === home.bot.hostId && target.panel.id === home.bot.id
  const targetBot = readHostBots(target.panel.hostId).find((entry) => entry.id === target.panel.id)
  if (
    !(options.fromOwnerRouting && isSameHomeBot) &&
    targetBot &&
    routeBotOpen(targetBot, { kind: 'item', uid: shown.item.uid })
  ) {
    return 'opened'
  }
  const openLocally = (): BotItemNumberOpen => {
    const page = target.opensFirst ?? options.always
    if (page && !openPage(page)) {
      return 'missing'
    }
    seedBotItemView({ hostId: home.bot.hostId, id: ownerId }, shown)
    openBotItem(target.panel, shown.item.uid, ownerId)
    return 'opened'
  }
  return options.fromOwnerRouting && isSameHomeBot
    ? runFromOwnerRouting(openLocally)
    : openLocally()
}

export function openBotItemReference(home: BotItemLinkHome, number: number, always?: Bot): void {
  void runBotItemLinkOpen(
    // Only Activity asks to open the page even when the item belongs to the home bot.
    [home.bot.hostId, home.bot.id, 'item', number, always ? 'page' : 'panel'],
    async (signal, openPage) => {
      // Join file-link ordering after deduplication so a repeat click shares the pending lookup.
      beginLinkOpenRequest()
      const unsubscribe = subscribeLinkOpenRequests(() => cancelPendingBotItemOpen())
      signal.addEventListener('abort', unsubscribe, { once: true })
      try {
        sayBotItemNotOpened(
          await openBotItemNumber(home, number, openPage, { signal, always }),
          home.bot.hostId
        )
      } finally {
        unsubscribe()
        signal.removeEventListener('abort', unsubscribe)
      }
    }
  )
}

/** An item link's open: a newer click or navigation cancels it, so a late read can't pull focus
 *  back. `openPage` shows a bot's page as the link's own navigation, which doesn't cancel it.
 *  With `ignoreAutomaticSelection`, nor does a workspace Orca selects by itself. */
export function runBotItemLinkOpen(
  key: readonly (string | number)[],
  open: (signal: AbortSignal, openPage: typeof openBotHome) => Promise<void>,
  options?: { supersede?: boolean; ignoreAutomaticSelection?: boolean }
): Promise<void> {
  return runBotThreadOpen(
    JSON.stringify(key),
    (signal) =>
      withBotThreadOpenNavigation(
        signal,
        (navigate) =>
          open(signal, (bot, onNotified) => navigate(() => openBotHome(bot, onNotified))),
        options
      ),
    { ...options, opensItem: true }
  )
}

/** Whether `bot`'s panel is about to be told what to show, so it restores and marks nothing first. */
export function hasPendingBotItemOpenRequest(bot: BotRef): boolean {
  return request !== null && request.bot === botRefKey(bot)
}

/** The ask waiting for `bot`'s panel to take it, or null. */
export function usePendingBotItemOpenRequest(bot: BotRef): BotItemOpenRequest | null {
  const pending = useSyncExternalStore(listeners.subscribe, () => request)
  return pending?.bot === botRefKey(bot) ? pending : null
}

/** Drops `ask` when the user stayed where they were instead of going to it, so nothing opens it later. */
export function declineBotItemOpenRequest(ask: BotItemOpenRequest): void {
  if (request === ask) {
    ask.follow?.cancel()
    request = null
    listeners.notify()
  }
}

/** Takes the ask for `bot`, once: hands an item's uid to `open`, or shows the list. */
export function useBotItemOpenRequest(
  bot: BotRef,
  open: (uid: string, ownerBotId?: string, follow?: ItemChatFollow) => void,
  showList?: () => void
): void {
  const pending = usePendingBotItemOpenRequest(bot)
  useEffect(() => {
    if (pending && request === pending) {
      request = null
      listeners.notify()
      if (pending.uid === null) {
        showList?.()
      } else {
        open(pending.uid, pending.ownerBotId, pending.follow)
      }
    }
  }, [pending, open, showList])
}
