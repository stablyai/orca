import { expect, it } from 'vitest'
import { buildRateLimitBuckets } from './gemini-bucket-formatting'

const EARLY = '2027-01-01T00:00:00Z'
const LATE = '2027-01-01T09:00:00Z'

// Google repeats every model as "_vertex"; read as models of their own, an unused account fills the list.
it('counts every listed variant of a Gemini model to its kind', () => {
  const buckets = buildRateLimitBuckets(
    [
      ['gemini-2.5-flash', 1, EARLY],
      ['gemini-2.5-flash-lite', 1, EARLY],
      ['gemini-2.5-flash-lite_vertex', 1, EARLY],
      ['gemini-2.5-flash_vertex', 0.579, EARLY],
      ['gemini-2.5-pro', 0, EARLY],
      ['gemini-2.5-pro_vertex', 0, LATE],
      ['gemini-3-flash-preview', 0.7, EARLY],
      ['gemini-3-flash-preview_vertex', 1, EARLY]
    ].map(([modelId, remainingFraction, resetTime]) => ({
      modelId: String(modelId),
      remainingFraction: Number(remainingFraction),
      resetTime: String(resetTime)
    }))
  )
  expect(buckets.map((b) => [b.name, b.usedPercent, b.resetsAt])).toEqual([
    ['Flash', 42, Date.parse(EARLY)],
    ['Flash Lite', 0, Date.parse(EARLY)],
    ['Pro', 100, Date.parse(LATE)]
  ])
})
