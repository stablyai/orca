// Stats & Usage › prompt cache › rates per provider, split by source, with short and unknown runs.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { PromptCacheStatsTable } from './PromptCacheStatsSection'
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

export const bySource = defineFixture({
  width: 640,
  render: () => (
    <div className="bg-background p-4">
      <PromptCacheStatsTable
        breakdown={{
          pending: false,
          rows: [
            {
              source: 'workers',
              agent: 'claude',
              summary: summary(
                bucket(6, 900_000, 610_000, 250_000),
                bucket(3, 1_500_000, 1_499_700, 300),
                1
              )
            },
            {
              source: 'automations',
              agent: 'claude',
              summary: summary(
                bucket(4, 400_000, 220_000),
                bucket(0, 0, 0),
                0,
                bucket(2, 30_000, 9_000)
              )
            },
            {
              source: 'bots',
              agent: 'codex',
              summary: summary(bucket(2, 200_000, 150_000), bucket(5, 800_000, 760_000))
            },
            {
              source: 'workers',
              agent: 'grok',
              summary: summary(bucket(0, 0, 0), bucket(0, 0, 0), 2)
            }
          ]
        }}
      />
    </div>
  )
})
