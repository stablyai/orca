import { expect, it } from 'vitest'
import { requestCodexBackendUsage } from './codex-backend-usage-client'

it('names a weekly limit by its metered feature when limit_name is blank', async () => {
  const body = {
    plan_type: 'pro',
    additional_rate_limits: [
      {
        limit_name: '  ',
        metered_feature: 'codex_spark',
        rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 604_800 } }
      }
    ]
  }
  const limits = await requestCodexBackendUsage(
    async () => new Response(JSON.stringify(body)),
    {},
    new AbortController().signal
  )

  expect(limits?.weeklyBuckets?.map(({ name, usedPercent }) => ({ name, usedPercent }))).toEqual([
    { name: 'codex_spark', usedPercent: 40 }
  ])
})
