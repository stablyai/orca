import { defineMethod } from '../../core'
import type { PromptCacheBreakdown } from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import { automationPromptCacheBreakdownRows } from '../../../../../shared/automations/history/automation-prompt-cache-breakdown'

/** This host's prompt cache hit rates per source and agent, for Stats & Usage. */
export const AUTOMATION_PROMPT_CACHE_STATS_METHOD = defineMethod({
  name: 'automation.promptCacheStats',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: async (_params, { runtime }): Promise<PromptCacheBreakdown> => ({
    rows: automationPromptCacheBreakdownRows(
      runtime.listAutomations(),
      runtime.listAutomationRuns()
    ),
    pending: false
  })
})
