import { describe, expect, it } from 'vitest'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse
} from '../../shared/ai-vault/search/ai-vault-search-types'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { formatSessionSearchResponse } from './agent-session-search-format'
import { followUpServerFlag } from '../hosts/remote-server-selection'

const results = {
  kind: 'results',
  hits: [],
  page: { cursor: 'opaque-cursor', hasMore: true },
  generation: 1,
  truncated: { candidates: false, snippets: 0, query: false, freshness: false },
  durationMs: 4
} satisfies Extract<AiVaultSearchResponse, { kind: 'results' }>

describe('session search output', () => {
  it('prints a next-page command that repeats the query and filters the cursor is bound to', () => {
    const request: AiVaultSearchRequest = {
      query: 'blank',
      scope: 'conversation',
      limit: 20,
      filters: {
        agents: ['claude'],
        scopePaths: ['/home/dev/repo'],
        since: '2026-08-01T00:00:00Z',
        sort: 'newest'
      }
    }

    const output = formatSessionSearchResponse(results, { request })

    expect(output).toContain('Next page: ')
    expect(output).toContain(
      ' search --query blank --scope conversation --limit 20 --sort newest --since 2026-08-01T00:00:00Z --agent claude --path /home/dev/repo --cursor opaque-cursor'
    )
  })

  it('keeps the selected environment and a query that starts with --', () => {
    const output = formatSessionSearchResponse(results, {
      request: { query: '--watch' },
      serverFlag: '--environment build-server'
    })

    expect(output).toContain(
      ` search ${quoteCliCommandArgument('--query=--watch')} --environment build-server --cursor opaque-cursor`
    )
  })

  it('passes a dotted query as its own argument', () => {
    const output = formatSessionSearchResponse(results, {
      request: { query: 'package.json' }
    })

    expect(output).toContain(' search --query package.json --cursor opaque-cursor')
  })

  it('repeats an explicit local pin so an inherited pairing does not reroute the next page', () => {
    const output = formatSessionSearchResponse(results, {
      request: { query: 'blank' },
      serverFlag: followUpServerFlag(new Map([['environment', 'Local']]))
    })

    expect(output).toContain(' search --query blank --environment local --cursor opaque-cursor')
  })
})
