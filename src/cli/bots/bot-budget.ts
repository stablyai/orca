import type { BotDailyBudgetStatus } from '../../shared/bots/bot-daily-budget'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import { callBots, findBot } from './bot'

export const BOT_BUDGET_HANDLERS: Record<string, CommandHandler> = {
  'bot budget': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'Choose a bot with --bot <name>.')
    }
    const bot = await findBot(client, selector)
    const result = await callBots<BotDailyBudgetStatus>(client, 'bots.budget', { botId: bot.id })
    printResult(result, json, (status) => {
      const amount = (value: number) => `$${(value / 1_000_000).toFixed(6)}`
      const limit = status.policy ? amount(status.policy.limitMicrousd) : 'not configured'
      return [
        `${bot.name}: ${status.reason}`,
        `Estimated API-equivalent USD: ${status.dayStartsAt === null ? 'no configured accounting period' : amount(status.usedMicrousd)} / ${limit}`,
        `Time zone: ${status.policy?.timezone ?? 'not configured'}`,
        `Next reset: ${status.resetsAt === null ? 'not configured' : new Date(status.resetsAt).toISOString()}`,
        `Observed at: ${new Date(status.observedAt).toISOString()}`,
        `Coverage began: ${new Date(status.coverageStartedAt).toISOString()}`,
        `Unpriced events: ${status.unpricedEvents}; incomplete turns or coverage gaps: ${status.incompleteTurns}`,
        'Sources: qualified Claude SDK query-pipeline list estimates and verified Codex token deltas; external helper charges are outside this coverage.',
        'Observed-cost admission guard; admitted work may finish and exceed the threshold.'
      ].join('\n')
    })
  }
}
