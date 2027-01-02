import { describe, expect, it } from 'vitest'
import { formatSessionSearchResponse } from './agent-session-search-format'

function formatWithFreshness(freshness: boolean): string {
  return formatSessionSearchResponse(
    {
      kind: 'results',
      hits: [],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness },
      durationMs: 4
    },
    { request: { query: 'reconcileneedle', freshness: 'wait-until-current' } }
  )
}

describe('formatSessionSearchResponse', () => {
  it('reports an incomplete index refresh without claiming a timeout when freshness is truncated', () => {
    const stale = formatWithFreshness(true)
    expect(stale).toContain(
      'index refresh did not complete; these results come from the index as it stood'
    )
    expect(stale).not.toMatch(/timed?\s*out/i)

    expect(formatWithFreshness(false)).not.toContain('index refresh did not complete')
  })
})
