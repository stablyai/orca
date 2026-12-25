import { expect, it } from 'vitest'
import { readCodexContextUsage } from './codex-context-usage'

function read(last: Record<string, number>, modelContextWindow = 200_000) {
  return readCodexContextUsage(
    {
      tokenUsage: {
        modelContextWindow,
        last: { totalTokens: 115, ...last },
        total: { inputTokens: 600, cachedInputTokens: 500, totalTokens: 1000 }
      }
    },
    42
  )
}

it('uses the last inclusive input for the split, keeping output only in the window total', () => {
  expect(read({ inputTokens: 100, cachedInputTokens: 80 })).toMatchObject({
    used: { kind: 'report', usedTokens: 115, categories: [] },
    lastRequest: { kind: 'measured', cacheReadTokens: 80, freshInputTokens: 20, capturedAt: 42 }
  })
  expect(read({ input_tokens: 100, cached_input_tokens: 120 })?.lastRequest).toEqual({
    kind: 'measured',
    cacheReadTokens: 100,
    freshInputTokens: 0,
    capturedAt: 42
  })
})

it('distinguishes a measured zero from a missing counter or post-compaction total', () => {
  expect(read({ inputTokens: 100, cachedInputTokens: 0 })?.lastRequest).toEqual({
    kind: 'measured',
    cacheReadTokens: 0,
    freshInputTokens: 100,
    capturedAt: 42
  })
  const unknown = { kind: 'unknown', capturedAt: 42 }
  expect(read({ inputTokens: 100 })?.lastRequest).toEqual(unknown)
  expect(read({ inputTokens: 0, cachedInputTokens: 0 })?.lastRequest).toEqual(unknown)
  expect(read({})).toMatchObject({
    used: { kind: 'report', usedTokens: 115 },
    lastRequest: unknown
  })
  expect(read({ inputTokens: 100, cachedInputTokens: 80 }, 0)).toEqual({
    used: unknown,
    lastRequest: unknown
  })
})
