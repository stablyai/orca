import { defineMethod } from '../../core'
import type { PromptCacheBreakdown } from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import {
  automationPromptCacheBreakdownRows,
  automationPromptCacheItems,
  automationPromptCacheSummaries,
  automationUsagePending
} from '#shared/automations/history/automation-prompt-cache-breakdown'
import { summarizeWorkerPromptCache } from '../../../orchestration/workers/usage/worker-dispatch-usage-summary'
import { recordAndReadWorkerUsage } from './worker-usage-read'

/** This host's prompt cache hit rates per source and agent, and per automation, bot and worker
 *  agent, for Stats & Usage. */
export const AUTOMATION_PROMPT_CACHE_STATS_METHOD = defineMethod({
  name: 'automation.promptCacheStats',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async (_params, { runtime }): Promise<PromptCacheBreakdown> => {
    const runs = runtime.parts.commands.automations.listRuns()
    const automations = automationPromptCacheSummaries(
      runtime.parts.commands.automations.list(),
      runs
    )
    const bots = new Map(runtime.parts.bots.records.list().map((bot) => [bot.id, bot.name]))
    const workers = await recordAndReadWorkerUsage(runtime)
    const workerAgents = summarizeWorkerPromptCache(workers.recorded)
    return {
      rows: [
        ...automationPromptCacheBreakdownRows(automations),
        ...workerAgents.map(({ agent, summary }) => ({
          source: 'workers' as const,
          agent,
          summary
        }))
      ],
      items: [
        ...automationPromptCacheItems(automations, (botId) => bots.get(botId) ?? null),
        ...workerAgents.map(({ agent, summary }) => ({
          kind: 'workers' as const,
          key: agent,
          label: agent,
          summary
        }))
      ],
      // Run and worker usage is collected after they finish: the client asks again meanwhile.
      pending: workers.pending || automationUsagePending(runs, Date.now())
    }
  }
})
