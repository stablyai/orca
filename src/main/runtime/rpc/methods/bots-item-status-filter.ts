import {
  BOT_ITEM_OPEN_STATUSES,
  BOT_ITEM_STATUSES,
  type BotItemStatus
} from '../../../../shared/bots/items/bot-items'
import type { BotItemsList } from '../../../../shared/rpc-contract/bots-items-params'
import type { RpcContext } from '../core'
import { botItemStatusesForClient } from './bots-items-waiting-compat'

// Legacy Planned filters include every custom group. New clients request exact buckets.
export function itemStatusFilter(
  params: ReturnType<typeof BotItemsList.parse>,
  context: RpcContext
) {
  const custom =
    params.customStatuses || params.statuses?.some((choice) => typeof choice === 'object')
  // A downgrade can discard the catalog. Existing keys remain readable even then.
  const exactStatuses = custom
    ? params.statuses?.map((choice) => (typeof choice === 'string' ? choice : choice.custom))
    : undefined
  const statuses: readonly BotItemStatus[] = params.statuses?.length
    ? botItemStatusesForClient(
        params.statuses.map((choice) => (typeof choice === 'string' ? choice : 'planned')),
        context
      )
    : params.all
      ? BOT_ITEM_STATUSES
      : BOT_ITEM_OPEN_STATUSES
  return {
    statuses,
    splitCustomCounts: custom,
    ...(exactStatuses?.length && statuses.includes('planned')
      ? { exactStatuses: [...exactStatuses, ...statuses.filter((s) => s !== 'planned')] }
      : {})
  }
}
