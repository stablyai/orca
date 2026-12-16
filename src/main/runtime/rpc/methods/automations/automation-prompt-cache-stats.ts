import { defineMethod } from '../../core'
import type { PromptCacheBreakdown } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import {
  automationPromptCacheBreakdownRows,
  automationPromptCacheItems,
  automationPromptCacheSummaries
} from '../../../../../shared/automations/history/automation-prompt-cache-breakdown'

/** This host's prompt cache hit rates per source and agent, and per automation, bot and worker
 *  agent, for Stats & Usage. */
export const AUTOMATION_PROMPT_CACHE_STATS_METHOD = defineMethod({
  name: 'automation.promptCacheStats',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async (_params, { runtime }): Promise<PromptCacheBreakdown> => {
    const automations = automationPromptCacheSummaries(
      runtime.listAutomations(),
      runtime.listAutomationRuns()
    )
    const bots = new Map(runtime.bots.list().map((bot) => [bot.id, bot.name]))
    return {
      rows: automationPromptCacheBreakdownRows(automations),
      items: automationPromptCacheItems(automations, (botId) => bots.get(botId) ?? null),
      pending: false
    }
  }
})
