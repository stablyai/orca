import { reconcileBotBudgetUnsupportedWork } from '../../bot-budget-work-reconciliation'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotBudgetRead, BotBudgetSet } from '../../../../shared/rpc-contract/bot-budget-params'
import { parseBotBudgetUsd } from '../../../../shared/bots/bot-budget-calendar'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { requireBotBudgetOwner } from './bots-budget-owner'

function requireBudgetBot(context: RpcContext, botId: string): void {
  if (!context.runtime.bots.list().some((bot) => bot.id === botId)) {
    throw new InvalidArgumentError('bot_not_found')
  }
}

export const BOT_BUDGET_METHODS = [
  defineMethod({
    name: 'bots.budget',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotBudgetRead,
    handler: async ({ botId }, context) => {
      requireBudgetBot(context, botId)
      await reconcileBotBudgetUnsupportedWork(context.runtime, botId)
      const store = await context.runtime.openAgentSessionRecordStore()
      return store.botBudgets.apply({ action: 'status', botId })
    }
  }),
  defineMethod({
    name: 'bots.budget.set',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotBudgetSet,
    handler: async (params, context) => {
      requireBotBudgetOwner(context)
      requireBudgetBot(context, params.botId)
      if (params.enabled) {
        await reconcileBotBudgetUnsupportedWork(context.runtime, params.botId)
      }
      const store = await context.runtime.openAgentSessionRecordStore()
      const status = await store.botBudgets.apply({
        action: 'policy',
        policy: {
          botId: params.botId,
          enabled: params.enabled,
          timezone: params.timezone,
          limitMicrousd: parseBotBudgetUsd(params.limitUsd),
          expectedRevision: params.expectedRevision
        }
      })
      const host = getStructuredAgentSessionHost()
      for (const record of store.listRecords()) {
        host?.queued.refresh(record.sessionId)
      }
      context.runtime.notifyBotsChanged({ botIds: [params.botId], kinds: ['settings', 'status'] })
      return status
    }
  })
] as const
