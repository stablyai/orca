// Stats & Usage › overview › prompt cache card: headline figures and a hit rate bar per provider.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { PromptCacheOverviewSummary } from './PromptCacheOverviewCard'
import type { PromptCacheSummary } from '#shared/agent-usage/prompt-cache/prompt-cache-stats'

const bucket = (runs: number, promptTokens: number, cacheReadTokens: number) => ({
  runs,
  promptTokens,
  cacheReadTokens,
  cacheWriteTokens: 0
})
const none = bucket(0, 0, 0)
const summary = (
  first: ReturnType<typeof bucket>,
  resumed: ReturnType<typeof bucket>,
  unknownRuns = 0,
  short = none
): PromptCacheSummary => ({ first, resumed, short, unknownRuns })

export const recording = defineFixture({
  width: 720,
  render: () => (
    <div className="@container bg-background p-4">
      <PromptCacheOverviewSummary
        onViewBreakdown={() => {}}
        breakdown={{ pending: true, rows: [], items: [] }}
      />
    </div>
  )
})

export const overview = defineFixture({
  width: 720,
  render: () => (
    <div className="@container bg-background p-4">
      <PromptCacheOverviewSummary
        onViewBreakdown={() => {}}
        breakdown={{
          pending: false,
          rows: [
            {
              source: 'workers',
              agent: 'claude',
              summary: summary(bucket(6, 900_000, 610_000), bucket(3, 1_500_000, 1_499_700), 1)
            },
            {
              source: 'bots',
              agent: 'codex',
              summary: summary(bucket(2, 200_000, 150_000), bucket(5, 800_000, 760_000))
            },
            { source: 'workers', agent: 'grok', summary: summary(none, none, 2) }
          ],
          items: []
        }}
      />
    </div>
  )
})
