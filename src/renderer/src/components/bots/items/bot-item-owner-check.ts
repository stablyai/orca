// Tells an item that is gone from one that moved to another bot.
import { createContext } from 'react'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'
import { botHostLinkReadMark, botHostLinkReadSince } from '@/lib/bot-host-link-read'
import type { BotRef } from '@/lib/bot-hosts'
import { isRuntimeScopeForbiddenError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isBotItemGone } from './bot-item-view-scheduler'

export type OwnerCheckResult = 'present' | 'deleted' | 'forbidden' | 'failed'

export function botItemOwnerCheckError(error: unknown): OwnerCheckResult {
  if (isBotItemGone(error)) {
    return 'deleted'
  }
  return isRuntimeScopeForbiddenError(error) ? 'forbidden' : 'failed'
}

/** A deleted bot keeps its items, so an item whose new owner isn't on a freshly read list is gone. */
export async function checkMovedItemOwner({ hostId, id }: BotRef): Promise<OwnerCheckResult> {
  const isListed = (): boolean => readHostBots(hostId).some((bot) => bot.id === id)
  if (isListed()) {
    return 'present'
  }
  const mark = botHostLinkReadMark()
  await refreshBotHost(hostId)
  if (isListed()) {
    return 'present'
  }
  return botHostLinkReadSince(hostId, mark) ? 'deleted' : 'failed'
}

// A bot-scoped not_found can mean the item moved to another bot.
export const BotItemOwnerCheck = createContext<(() => Promise<OwnerCheckResult>) | null>(null)
