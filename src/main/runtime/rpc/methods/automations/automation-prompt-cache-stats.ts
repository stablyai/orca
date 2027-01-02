import { defineMethod } from '../../core'
import {
  mergePromptCacheItems,
  PROMPT_CACHE_OTHER_AGENT,
  type PromptCacheBreakdown
} from '#shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import {
  automationPromptCacheBreakdownRows,
  automationPromptCacheItems,
  automationPromptCacheSummaries,
  automationUsagePending
} from '#shared/automations/history/automation-prompt-cache-breakdown'
import { summarizeWorkerPromptCache } from '../../../orchestration/workers/usage/worker-dispatch-usage-summary'
import { recordAndReadWorkerUsage } from './worker-usage-read'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import { botTurnUsageRecording } from '../../../../bots/turns/bot-turn-usage-recorder'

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
    const botName = (botId: string): string | null => bots.get(botId) ?? null
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const now = Date.now()
    const [workers, botTurns] = await Promise.all([
      recordAndReadWorkerUsage(runtime),
      orchestrationReader().read(db, 'botTurnPromptCache', { now })
    ])
    const workerAgents = summarizeWorkerPromptCache(workers.recorded)
    return {
      rows: [
        ...automationPromptCacheBreakdownRows(automations),
        ...workerAgents.map(({ agent, summary }) => ({
          source: 'workers' as const,
          agent,
          summary
        })),
        // Bot chat turns; a bot's automation runs are already counted with bots above.
        ...botTurns.byProvider.map(({ provider, summary }) => ({
          source: 'bots' as const,
          agent: provider ?? PROMPT_CACHE_OTHER_AGENT,
          summary
        }))
      ],
      // A bot's chat turns join its automations' item.
      items: mergePromptCacheItems([
        ...automationPromptCacheItems(automations, botName),
        ...botTurns.byBot.map(({ botId, summary }) => ({
          kind: 'bot' as const,
          key: botId,
          label: botName(botId) ?? botId,
          summary
        })),
        ...workerAgents.map(({ agent, summary }) => ({
          kind: 'workers' as const,
          key: agent,
          label: agent,
          summary
        }))
      ]),
      // Run, worker and bot turn usage is collected after they finish: the client asks again meanwhile.
      pending: workers.pending || automationUsagePending(runs, now) || botTurnUsageRecording()
    }
  }
})
