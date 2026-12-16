// Stats & Usage › prompt cache › per-provider rates split by source, then one row per automation, bot and worker agent.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { PromptCacheStatsTable } from './PromptCacheStatsSection'
import { PromptCacheItemsTable } from './PromptCacheItemsTable'
import type { PromptCacheBreakdown } from '../../../../shared/agent-usage/prompt-cache/prompt-cache-breakdown'
import type { PromptCacheSummary } from '../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'

const bucket = (
  runs: number,
  promptTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens = 0
) => ({
  runs,
  promptTokens,
  cacheReadTokens,
  cacheWriteTokens
})
const summary = (
  first: ReturnType<typeof bucket>,
  resumed: ReturnType<typeof bucket>,
  unknownRuns = 0,
  short = bucket(0, 0, 0)
): PromptCacheSummary => ({ first, resumed, short, unknownRuns })

const claudeWorkers = summary(
  bucket(6, 900_000, 610_000, 250_000),
  bucket(3, 1_500_000, 1_499_700, 300),
  1
)
const nightly = summary(bucket(4, 400_000, 220_000), bucket(0, 0, 0), 0, bucket(2, 30_000, 9_000))
const reviewBot = summary(bucket(2, 200_000, 150_000), bucket(5, 800_000, 760_000))
const grokWorkers = summary(bucket(0, 0, 0), bucket(0, 0, 0), 2)

const breakdown: PromptCacheBreakdown = {
  pending: false,
  rows: [
    { source: 'workers', agent: 'claude', summary: claudeWorkers },
    { source: 'automations', agent: 'claude', summary: nightly },
    { source: 'bots', agent: 'codex', summary: reviewBot },
    { source: 'workers', agent: 'grok', summary: grokWorkers }
  ],
  items: [
    { kind: 'workers', key: 'claude', label: 'claude', summary: claudeWorkers },
    { kind: 'automation', key: 'auto-1', label: 'Nightly dependency check', summary: nightly },
    { kind: 'bot', key: 'bot-1', label: 'Review helper', summary: reviewBot },
    { kind: 'workers', key: 'grok', label: 'grok', summary: grokWorkers }
  ]
}

export const bySource = defineFixture({
  width: 640,
  render: () => (
    <div className="space-y-3 bg-background p-4">
      <PromptCacheStatsTable breakdown={breakdown} />
      <PromptCacheItemsTable items={breakdown.items} />
    </div>
  )
})
