import { createContext, useContext } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import type { Bot } from '../../../../../shared/bot-types'

/** Whether the open item's host is offline or reconnecting, scoped to the item's view and portals. */
export const BotItemOfflineContext = createContext(false)

export function useBotItemOffline(): boolean {
  return useContext(BotItemOfflineContext)
}

/** True when either the item's live host or its enclosing pane/popover is offline. */
export function useBotItemHostOffline(hostId: Bot['hostId']): boolean {
  const hostOffline = useBotHostOffline(hostId)
  return useBotItemOffline() || hostOffline
}
