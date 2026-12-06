import { expect, it } from 'vitest'
import { parseMiniMaxUsageResponse } from './minimax-fetcher-parse'

it('reads a configured weekly-only model over another model that has a session meter', async () => {
  const body = {
    model_remains: [
      { model_name: 'M3', current_weekly_remaining_percent: 74 },
      {
        model_name: 'general',
        current_interval_remaining_percent: 50,
        start_time: 1,
        end_time: 2,
        current_weekly_remaining_percent: 20
      }
    ]
  }
  const limits = await parseMiniMaxUsageResponse(
    {
      response: new Response(JSON.stringify(body)),
      requestHeaderNames: [],
      cookieNames: [],
      transport: 'api-key'
    },
    'M3'
  )

  expect(limits.session).toBeNull()
  expect(limits.weekly?.usedPercent).toBe(26)
  expect(limits.weeklyBuckets?.map((bucket) => bucket.name)).toEqual(['M3', 'general'])
})
