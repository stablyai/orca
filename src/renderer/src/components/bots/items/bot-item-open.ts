// Opening an item from outside the panel (a chat's item chip): that bot's Items tab shows it. The ask
// names its bot and is taken once, by that bot's panel, however often panels remount.
import { useEffect, useSyncExternalStore } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { openBotHome, readBots, refreshBotHost } from '@/lib/bot-catalog'
import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { withBotThreadOpenNavigation } from '@/lib/agent-session/open/bot-thread-open-navigation'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { routeBotOpen, runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { findBotByWorkspace } from '../bot-workspace'
import { botItemPanel } from '../../../../../shared/bots/bot-item-number-panel'

export type BotItemOpenRequest = { bot: string; uid: string; ownerBotId?: string }

let request: BotItemOpenRequest | null = null
const listeners = new Set<() => void>()

function announce(): void {
  listeners.forEach((listener) => listener())
}

export function openBotItem(bot: BotRef, uid: string, ownerBotId?: string): void {
  const targetBot = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
  if (targetBot && routeBotOpen(targetBot, { kind: 'item', uid })) {
    return
  }
  request = { bot: botRefKey(bot), uid, ownerBotId }
  useAppStore.getState().setRightSidebarTab('bot-activity')
  useAppStore.getState().setRightSidebarOpen(true)
  announce()
}

/** A chat's item chip: the Items panel of the chat's home, a bot's or a group's, opens the item. */
export function openBotItemInHome(uid: string, ownerBotId?: string): void {
  const workspaceId = useAppStore.getState().activeWorktreeId
  const home =
    findBotByWorkspace(readBots(), workspaceId) ?? botOfHomeWorkspace(readBotGroups(), workspaceId)
  if (home) {
    openBotItem(home, uid, ownerBotId)
  }
}

/** How an item link's open ended: `unreachable` when its computer didn't answer, as opposed to
 *  answering that it has no such item; `cancelled` when a newer navigation took over meanwhile. */
export type BotItemNumberOpen = 'opened' | 'missing' | 'unreachable' | 'cancelled'

async function openBotItemByRef(
  home: { bot: BotRef; group: boolean },
  ref: { kind: 'number'; number: number } | { kind: 'uid'; uid: string },
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal; fromOwnerRouting?: boolean } = {}
): Promise<BotItemNumberOpen> {
  // Only numbered links take the early shortcut; UID lookups resolve their owning bot via
  // `bots.items.owner.show` + `botItemPanel` first so cross-bot UIDs route to the true owner.
  if (!options.fromOwnerRouting && !home.group && ref.kind === 'number') {
    const homeBot = readHostBots(home.bot.hostId).find((entry) => entry.id === home.bot.id)
    if (homeBot && routeBotOpen(homeBot, { kind: 'itemNumber', number: ref.number })) {
      return 'opened'
    }
  }
  const shown = await callBotRpc<{ item: BotItem }>(home.bot, 'bots.items.owner.show', {
    item: ref.kind === 'number' ? String(ref.number) : ref.uid,
    newest: true
  }).catch((error: unknown) =>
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
  let target = botItemPanel(home, shown.item.owner.botId, readHostBots(home.bot.hostId))
  if (!target) {
    await refreshBotHost(home.bot.hostId)
    if (options.signal?.aborted) {
      return 'cancelled'
    }
    target = botItemPanel(home, shown.item.owner.botId, readHostBots(home.bot.hostId))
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
    openBotItem(target.panel, shown.item.uid, shown.item.owner.botId)
    return 'opened'
  }
  return options.fromOwnerRouting && isSameHomeBot
    ? runFromOwnerRouting(openLocally)
    : openLocally()
}

/**
 * An agent's link to its tracked work (`item:<n>`): the item with that number on `home`'s computer,
 * shown in the panel botItemPanel picks. `openPage` shows a bot's page first where that panel is
 * another bot's (`always`: every time, as a link opened from outside does).
 */
export function openBotItemNumber(
  home: { bot: BotRef; group: boolean },
  number: number,
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal; fromOwnerRouting?: boolean } = {}
): Promise<BotItemNumberOpen> {
  return openBotItemByRef(home, { kind: 'number', number }, openPage, options)
}

/** Opens a tracked item by its stable uid on `home`'s computer, using the same panel resolution as `openBotItemNumber`. */
export function openBotItemUid(
  home: { bot: BotRef; group: boolean },
  uid: string,
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal; fromOwnerRouting?: boolean } = {}
): Promise<BotItemNumberOpen> {
  return openBotItemByRef(home, { kind: 'uid', uid }, openPage, options)
}

/** An item link's open: a newer click or navigation cancels it, so a late read can't pull focus
 *  back. `openPage` shows a bot's page as the link's own navigation, which doesn't cancel it. */
export function runBotItemLinkOpen(
  key: readonly (string | number)[],
  open: (signal: AbortSignal, openPage: (bot: Bot) => boolean) => Promise<void>,
  options?: { supersede?: boolean }
): Promise<void> {
  return runBotThreadOpen(
    JSON.stringify(key),
    (signal) =>
      withBotThreadOpenNavigation(signal, (navigate) =>
        open(signal, (bot) => navigate(() => openBotHome(bot)))
      ),
    options
  )
}

/** Whether `bot`'s panel is about to open straight into one item instead of showing its Items list. */
export function hasPendingBotItemOpenRequest(bot: BotRef): boolean {
  return request !== null && request.bot === botRefKey(bot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The ask waiting for `bot`'s panel to take it, or null. */
export function usePendingBotItemOpenRequest(bot: BotRef): BotItemOpenRequest | null {
  const pending = useSyncExternalStore(subscribe, () => request)
  return pending?.bot === botRefKey(bot) ? pending : null
}

/** Drops `ask` when the user stayed where they were instead of going to it, so nothing opens it later. */
export function declineBotItemOpenRequest(ask: BotItemOpenRequest): void {
  if (request === ask) {
    request = null
    announce()
  }
}

/** Takes the ask for an item of `bot`, once, and hands its uid to `open`. */
export function useBotItemOpenRequest(
  bot: BotRef,
  open: (uid: string, ownerBotId?: string) => void
): void {
  const pending = usePendingBotItemOpenRequest(bot)
  useEffect(() => {
    if (pending && request === pending) {
      request = null
      announce()
      open(pending.uid, pending.ownerBotId)
    }
  }, [pending, open])
}
