// A chat's item chip or the sidebar's Suggestions count targets one bot's panel, once.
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
import { appStoreActions } from '@/store/actions'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { findBotByWorkspace } from '../bot-workspace'
import { botItemPanel } from '../../../../../shared/bots/bot-item-number-panel'

export type BotPanelOpenRequest =
  | { bot: string; kind: 'item'; uid: string; ownerBotId?: string }
  | { bot: string; kind: 'suggestions' }

type Request = (BotPanelOpenRequest | { kind: 'opening' }) & { release?: () => void }

let request: Request | null = null
const listeners = new Set<() => void>()

function setRequest(next: Request | null): void {
  request?.release?.()
  request = next
  if (next && next.kind !== 'opening') {
    appStoreActions.setRightSidebarTab('bot-activity')
    appStoreActions.setRightSidebarOpen(true)
    if (next.kind === 'suggestions' && request === next) {
      next.release = subscribeAppStoreKeys(
        [
          'activeWorktreeId',
          'activeWorkspaceExecutionHostId',
          'activeView',
          'activePendingCreationId',
          'rightSidebarOpen',
          'rightSidebarTab',
          'rightSidebarRouteRequestId'
        ],
        () => declineBotPanelOpenRequest(next)
      )
    }
  }
  listeners.forEach((listener) => listener())
}

// Reserve the same slot while the workspace opens, before the panel can take the request.
export function beginBotSuggestionsRequest(
  bot: BotRef,
  release: () => void
): { current: () => boolean; finish: (opened: boolean) => void } {
  const opening = { kind: 'opening', release } as const
  setRequest(opening)
  return {
    current: () => request === opening,
    finish: (opened: boolean) => {
      if (request === opening) {
        setRequest(opened ? { bot: botRefKey(bot), kind: 'suggestions' } : null)
      }
    }
  }
}

export function cancelBotSuggestionsRequest(): void {
  if (request && request.kind !== 'item') {
    setRequest(null)
  }
}

export function openBotItem(bot: BotRef, uid: string, ownerBotId?: string): void {
  const targetBot = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
  if (targetBot && routeBotOpen(targetBot, { kind: 'item', uid })) {
    return
  }
  setRequest({ bot: botRefKey(bot), kind: 'item', uid, ownerBotId })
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

/**
 * An agent's link to its tracked work (`item:<n>`): the item with that number on `home`'s computer,
 * shown in the panel botItemPanel picks. `openPage` shows a bot's page first where that panel is
 * another bot's (`always`: every time, as a link opened from outside does).
 */
export async function openBotItemNumber(
  home: { bot: BotRef; group: boolean },
  number: number,
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal; fromOwnerRouting?: boolean } = {}
): Promise<BotItemNumberOpen> {
  if (!options.fromOwnerRouting && !home.group) {
    const homeBot = readHostBots(home.bot.hostId).find((entry) => entry.id === home.bot.id)
    if (homeBot && routeBotOpen(homeBot, { kind: 'itemNumber', number })) {
      return 'opened'
    }
  }
  const shown = await callBotRpc<{ item: BotItem }>(home.bot, 'bots.items.owner.show', {
    item: String(number),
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
  return request?.kind === 'item' && request.bot === botRefKey(bot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The ask waiting for `bot`'s panel to take it, or null. */
export function usePendingBotPanelOpenRequest(bot: BotRef): BotPanelOpenRequest | null {
  const pending = useSyncExternalStore(subscribe, () =>
    request?.kind === 'opening' ? null : request
  )
  return pending?.bot === botRefKey(bot) ? pending : null
}

/** Drops `ask` when the user stayed where they were instead of going to it, so nothing opens it later. */
export function declineBotPanelOpenRequest(ask: BotPanelOpenRequest): void {
  if (request === ask) {
    setRequest(null)
  }
}

export function isCurrentBotPanelOpenRequest(ask: BotPanelOpenRequest): boolean {
  return request === ask
}

export function useBotItemOpenRequest(
  bot: BotRef,
  open: (uid: string, ownerBotId?: string) => void,
  showSuggestions?: () => void
): void {
  const pending = usePendingBotPanelOpenRequest(bot)
  useEffect(() => {
    if (pending && request === pending && (pending.kind === 'item' || showSuggestions)) {
      setRequest(null)
      if (pending.kind === 'item') {
        open(pending.uid, pending.ownerBotId)
      } else {
        showSuggestions?.()
      }
    }
  }, [pending, open, showSuggestions])
}
