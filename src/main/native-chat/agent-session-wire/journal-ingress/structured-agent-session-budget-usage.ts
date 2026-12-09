import type { BotBudgetUsageObservation } from '../../../../shared/bots/bot-daily-budget'
import type { StructuredAgentSessionSinkQueue } from './structured-agent-session-event-sink-queue'

export function budgetUsagePublication(queue: Pick<StructuredAgentSessionSinkQueue, 'submit'>) {
  return {
    recordBudgetUsage: (observation: BotBudgetUsageObservation) =>
      queue.submit({
        bytes: Buffer.byteLength(JSON.stringify(observation), 'utf8') + 512,
        operations: 1,
        run: async (bound) => {
          await bound.journal.write({ kind: 'budget-usage', observation })
          bound.publish()
        }
      })
  }
}
