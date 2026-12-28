// A bot's Needs you items for the Activity tab: only what waits on the owner, without counts, closed
// items or linked work, so a phone on cellular reads a few rows rather than the bot's whole list.
import {
  botChangeConcerns,
  readBotChangeScope
} from '../../../src/shared/bots/core/bot-change-scope'
import type { BotItem } from '../../../src/shared/bots/items/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { readBotItems } from '../bots/items/bot-item-operations'
import { ReadCrossedReconnectError } from '../query/host-query-errors'
import { hostConnectionEpoch } from '../query/host-status-query'
import { defineHostQuery } from '../query/host-query'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'

// One botsChanged burst reads once.
const ACTIVITY_ITEMS_FLOOR_MS = 3000
// Keep answers warm across Feed <-> Bots switches while bounding idle memory; Activity revalidates on open.
const ACTIVITY_ITEMS_STALE_MS = 60_000
const ACTIVITY_ITEMS_GC_MS = 5 * 60_000

/** `count` is the bot's Needs you item count from Home's bots read: a new count is a new read, so a
 *  relayed server whose notices don't reach this phone still refreshes when Home's count moves. */
export type ActivityBotItemsInput = { botId: string; count: number }

export const activityBotItemsQuery = defineHostQuery<ActivityBotItemsInput, readonly BotItem[]>({
  family: 'activity.botItems',
  fetch: async (client, target, input) => {
    const epoch = hostConnectionEpoch(client)
    const scoped =
      target.exec === LOCAL_EXECUTION_HOST_ID
        ? client
        : scopeRpcClientToExecutionHost(client, target.exec)
    const read = await readBotItems(scoped, input.botId, { needsYouOnly: true })
    if (epoch !== hostConnectionEpoch(client)) {
      throw new ReadCrossedReconnectError()
    }
    if (read.kind === 'failed') {
      throw new Error(read.message || 'Could not read bot items')
    }
    return read.value.items.filter((item) => item.status === 'needs_you')
  },
  // Keep answers warm across Feed <-> Bots switches; Activity, Home refocus, botsChanged, count moves and pull-to-refresh revalidate.
  staleTime: ACTIVITY_ITEMS_STALE_MS,
  gcTime: ACTIVITY_ITEMS_GC_MS,
  refetchOnWindowFocus: true,
  signal: {
    events: ['botsChanged'],
    floorMs: ACTIVITY_ITEMS_FLOOR_MS,
    matches: (event, _target, key) => {
      const input = key?.[4]
      const botId = input && typeof input === 'object' && 'botId' in input ? input.botId : undefined
      return botChangeConcerns(readBotChangeScope(event), {
        ...(typeof botId === 'string' ? { botId } : {}),
        kinds: ['items']
      })
    }
  }
})
