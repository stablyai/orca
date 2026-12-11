// Opening an item from outside the panel (a chat's item chip): that bot's Items tab shows it. The ask
// names its bot and is taken once, by that bot's panel, however often panels remount.
import { useEffect, useSyncExternalStore } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { readBots } from '@/lib/bot-catalog'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { findBotByWorkspace } from '../bot-workspace'
import { botItemPanel } from '../../../../../shared/bots/bot-item-number-panel'
import type { BotItemShow } from './use-bot-items'

export type ItemOpenOwnership = {
  ownerBotId?: string
  ownerHint?: BotRef
  /** Current owner returned by a host for this item. */
  owner?: BotRef
}

export type BotItemOpenRequest = ItemOpenOwnership & { bot: string; uid: string }

let request: BotItemOpenRequest | null = null
const listeners = new Set<() => void>()

function announce(): void {
  listeners.forEach((listener) => listener())
}

export function openBotItem(bot: BotRef, uid: string, ownership?: ItemOpenOwnership): void {
  request = { ...ownership, bot: botRefKey(bot), uid }
  useAppStore.getState().setRightSidebarTab('bot-activity')
  useAppStore.getState().setRightSidebarOpen(true)
  announce()
}

/** A chat's item chip: the Items panel of the chat's home, a bot's or a group's, opens the item. */
export function openBotItemInHome(uid: string, ownerBotId?: string): void {
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  const groups = readBotGroups()
  const home =
    findBotByWorkspace(readBots(), activeWorktreeId, activeWorkspaceExecutionHostId ?? undefined) ??
    botOfHomeWorkspace(
      activeWorkspaceExecutionHostId
        ? groups.filter((group) => group.hostId === activeWorkspaceExecutionHostId)
        : groups,
      activeWorktreeId
    )
  if (home) {
    openBotItem(home, uid, { ownerBotId })
  }
}

/** How an item link's open ended: `unreachable` when its computer didn't answer, as opposed to
 *  answering that it has no such item; `cancelled` when a newer navigation took over meanwhile. */
export type BotItemNumberOpen = 'opened' | 'missing' | 'unreachable' | 'cancelled'

function readLatestItemOnHost(hostId: ExecutionHostId, item: string): Promise<BotItemShow> {
  return callBotRpc({ hostId }, 'bots.items.owner.show', { item, newest: true })
}

/** Resolve a group item by exact UID on one member host, where reassignment leaves its history. */
export async function showGroupBotItem<T extends BotRef>(
  hostId: ExecutionHostId,
  uid: string,
  members: readonly T[]
): Promise<{ owner: T; page: BotItemShow } | null> {
  if (!members.some((member) => member.hostId === hostId)) {
    return null
  }
  const page = await readLatestItemOnHost(hostId, uid)
  const owner =
    page?.item.uid === uid &&
    members.find((member) => member.hostId === hostId && member.id === page.item.owner.botId)
  return owner ? { owner, page } : null
}

/**
 * An agent's link to its tracked work (`item:<n>`): the item with that number on `home`'s computer,
 * shown in the panel botItemPanel picks. `openPage` shows a bot's page first where that panel is
 * another bot's (`always`: every time, as a link opened from outside does).
 */
export async function openBotItemNumber(
  home: { bot: BotRef; group: boolean },
  number: number,
  openPage: (bot: Bot) => boolean,
  options: { always?: Bot; signal?: AbortSignal } = {}
): Promise<BotItemNumberOpen> {
  const shown = await readLatestItemOnHost(home.bot.hostId, String(number)).catch(
    (error: unknown) =>
      error instanceof RuntimeRpcCallError && error.code === 'not_found' ? null : undefined
  )
  if (options.signal?.aborted) {
    return 'cancelled'
  }
  if (shown === undefined) {
    return 'unreachable'
  }
  const target = shown && botItemPanel(home, shown.item.owner.botId, readHostBots(home.bot.hostId))
  if (!shown || !target) {
    return 'missing'
  }
  const page = target.opensFirst ?? options.always
  if (page && !openPage(page)) {
    return 'missing'
  }
  openBotItem(target.panel, shown.item.uid, {
    owner: { hostId: home.bot.hostId, id: shown.item.owner.botId }
  })
  return 'opened'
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
  open: (uid: string, ownership?: ItemOpenOwnership) => void
): void {
  const pending = usePendingBotItemOpenRequest(bot)
  useEffect(() => {
    if (pending && request === pending) {
      request = null
      announce()
      open(pending.uid, pending)
    }
  }, [pending, open])
}
