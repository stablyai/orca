// Tells an item that is gone from one that moved to another bot.
import { createContext } from 'react'
import { isRuntimeScopeForbiddenError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isBotItemGone } from './bot-item-view-scheduler'

export type OwnerCheckResult = 'present' | 'deleted' | 'forbidden' | 'failed'

export function botItemOwnerCheckError(error: unknown): OwnerCheckResult {
  if (isBotItemGone(error)) {
    return 'deleted'
  }
  return isRuntimeScopeForbiddenError(error) ? 'forbidden' : 'failed'
}
// A bot-scoped not_found can mean the item moved to another bot.
export const BotItemOwnerCheck = createContext<(() => Promise<OwnerCheckResult>) | null>(null)
