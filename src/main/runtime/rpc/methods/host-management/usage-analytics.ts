import { defineMethod } from '../../core'
import { requirePersonInteractionCaller } from '../../callers/require-person-caller'
import { BotUsageParams } from '#shared/rpc-contract/host-management/bot-usage-params'
import { UsageCallParams } from '#shared/backend/backend-service-contract'
import { invokeHostUsageAnalytics } from '../../../../usage/host-usage-analytics'

// The host that holds the agent transcripts computes their usage; clients only read it.
export const USAGE_ANALYTICS_METHODS = [
  defineMethod({
    name: 'usage.call',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: UsageCallParams,
    handler: async (params) => invokeHostUsageAnalytics(params)
  }),
  defineMethod({
    name: 'usage.botRequests',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotUsageParams,
    handler: async ({ range }, context) => {
      requirePersonInteractionCaller(context, 'view bot request usage')
      const { readBotRequestUsage } = await import('../../../bot-usage/read-bot-request-usage')
      return readBotRequestUsage(context.runtime, range, context.signal)
    }
  })
]
