// Opening an item from outside the panel (a chat's item chip): that bot's Items tab shows it. The ask
// names its bot and is taken once, by that bot's panel, however often panels remount.
import { useEffect, useSyncExternalStore } from 'react'
import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'

type Request = { bot: string; uid: string }

let request: Request | null = null
const listeners = new Set<() => void>()

function announce(): void {
  listeners.forEach((listener) => listener())
}

export function openBotItem(bot: BotRef, uid: string): void {
  request = { bot: botRefKey(bot), uid }
  useAppStore.getState().setRightSidebarTab('bot-activity')
  useAppStore.getState().setRightSidebarOpen(true)
  announce()
}

/**
 * An agent's link to its tracked work (`item:<n>`): the item with that number on `bot`'s computer, in
 * its own bot's Items tab. `reveal` first shows that bot's page; false when it can't. False when the
 * computer has no such item, or nothing opened.
 */
export async function openBotItemNumber(
  bot: Bot,
  number: number,
  reveal: (owner: Bot) => boolean = () => true
): Promise<boolean> {
  const shown = await callBotRpc<{ item: BotItem }>(bot, 'bots.items.owner.show', {
    item: String(number),
    newest: true
  }).catch(() => null)
  if (!shown) {
    return false
  }
  const ownerId = shown.item.owner.botId
  const owner =
    ownerId === bot.id ? bot : (readHostBots(bot.hostId).find((one) => one.id === ownerId) ?? bot)
  if (!reveal(owner)) {
    return false
  }
  openBotItem(owner, shown.item.uid)
  return true
}

/** Whether `bot`'s panel is about to open straight into one item instead of showing its Items list. */
export function hasPendingBotItemOpenRequest(bot: BotRef): boolean {
  return request !== null && request.bot === botRefKey(bot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Takes the ask for an item of `bot`, once, and hands its uid to `open`. */
export function useBotItemOpenRequest(bot: BotRef, open: (uid: string) => void): void {
  const pending = useSyncExternalStore(subscribe, () => request)
  const key = botRefKey(bot)
  useEffect(() => {
    if (pending && pending.bot === key && request === pending) {
      request = null
      announce()
      open(pending.uid)
    }
  }, [pending, key, open])
}
