import * as z from 'zod'
import type { BotDailyBudgetStatus } from '../../../src/shared/bots/bot-daily-budget'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const timestamp = z.number().int().nonnegative()
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const budgetStatus: z.ZodType<BotDailyBudgetStatus> = z.object({
  botId: z.string(),
  policy: z
    .object({
      botId: z.string(),
      enabled: z.boolean(),
      limitMicrousd: amount,
      timezone: z.string(),
      revision: amount
    })
    .nullable(),
  basis: z.literal('estimated_api_equivalent_usd'),
  reason: z.enum(['disabled', 'available', 'budget_exhausted', 'accounting_unavailable']),
  usedMicrousd: amount,
  unpricedEvents: amount,
  incompleteTurns: amount,
  coverageStartedAt: timestamp,
  dayStartsAt: timestamp.nullable(),
  resetsAt: timestamp.nullable(),
  observedAt: timestamp
})

export const botBudgetRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.budget',
    method: 'bots.budget',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-budget', budgetStatus)
  })
)

export const botBudgetSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.budget.set',
    method: 'bots.budget.set',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-budget-saved', budgetStatus)
  })
)
