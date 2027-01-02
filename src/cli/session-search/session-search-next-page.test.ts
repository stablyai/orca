import { describe, expect, it } from 'vitest'
import type { AiVaultSearchResponse } from '../../shared/ai-vault/search/ai-vault-search-types'
import { formatSessionSearchResponse } from './agent-session-search-format'

const results = {
  kind: 'results',
  hits: [],
  page: { cursor: 'opaque-cursor', hasMore: true },
  generation: 1,
  truncated: { candidates: false, snippets: 0, query: false, freshness: false },
  durationMs: 4
} satisfies Extract<AiVaultSearchResponse, { kind: 'results' }>

describe('session search next-page command', () => {
  it('keeps --fresh and --debug on the printed next-page command', () => {
    const output = formatSessionSearchResponse(results, {
      request: { query: 'blank', freshness: 'wait-until-current', debug: true }
    })

    expect(output).toContain(' search --query blank --fresh --debug --cursor opaque-cursor')
  })
})
