import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AiVaultSearchHit,
  AiVaultSearchRequest,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import {
  searchSessionService,
  setSessionSearchService
} from '../../ai-vault-search/session-search-service-registry'
import { searchAllExecutionHosts, type SessionSearchHostLeg } from './ai-vault-search-all-hosts'

type SeenCall = { cursor: string | undefined; freshness: AiVaultSearchRequest['freshness'] }

function page(hits: AiVaultSearchHit[], cursor: string | null = null): AiVaultSearchResponse {
  return {
    kind: 'results',
    hits,
    page: { cursor, hasMore: cursor !== null },
    generation: 1,
    truncated: { candidates: false, snippets: 0, query: false, freshness: false },
    durationMs: 1
  }
}

function hit(sessionId: string): AiVaultSearchHit {
  return {
    agent: 'claude',
    sessionId,
    title: sessionId,
    cwd: '/repo',
    branch: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    messageCount: 1,
    score: 1,
    source: { presence: 'present', filePath: `/repo/${sessionId}.jsonl` },
    evidence: { snippet: 'needle', role: 'user', timestamp: null },
    resumeCommand: `claude --resume ${sessionId}`
  }
}

afterEach(() => {
  setSessionSearchService(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AI Vault search freshness and cursor hygiene', () => {
  it('marks freshness truncated on timeout or reconcile failure and skips reconcile on cursors', async () => {
    vi.useFakeTimers()
    let calls = 0
    let nextReconcile: () => Promise<void> = () => new Promise<void>(() => undefined)
    setSessionSearchService({
      search: async () => page([]),
      status: async () => {
        throw new Error('unused')
      },
      reconcile: () => {
        calls += 1
        return nextReconcile()
      }
    })

    const timedOut = searchSessionService(
      { query: 'needle', freshness: 'wait-until-current' },
      'ipc',
      50
    )
    await vi.advanceTimersByTimeAsync(50)
    await expect(timedOut).resolves.toMatchObject({
      kind: 'results',
      truncated: { freshness: true }
    })
    expect(calls).toBe(1)

    nextReconcile = () => Promise.reject(new Error('disk busy'))
    const failed = await searchSessionService(
      { query: 'needle', freshness: 'wait-until-current' },
      'ipc',
      50
    )
    expect(failed).toMatchObject({ kind: 'results', truncated: { freshness: true } })
    expect(calls).toBe(2)

    const paged = await searchSessionService(
      { query: 'needle', freshness: 'wait-until-current', cursor: 'opaque-cursor' },
      'ipc',
      50
    )
    expect(paged).toMatchObject({ kind: 'results', truncated: { freshness: false } })
    expect(calls).toBe(2)
  })

  it('forwards freshness on initial all-hosts page only and strips it on page drains and loadMore', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const seenA: SeenCall[] = []
    const seenB: SeenCall[] = []
    const seenC: SeenCall[] = []
    const legA: SessionSearchHostLeg = {
      executionHostId: 'local',
      search: async (req) => {
        seenA.push({ cursor: req.cursor, freshness: req.freshness })
        return req.cursor === undefined
          ? page([hit('a-1'), hit('a-2')], 'a-p2')
          : page([hit('a-3')])
      }
    }
    const legB: SessionSearchHostLeg = {
      executionHostId: 'runtime:host-b',
      search: async (req) => {
        seenB.push({ cursor: req.cursor, freshness: req.freshness })
        return req.cursor === undefined ? page([], 'b-p2') : page([hit('b-1')])
      }
    }
    const legC: SessionSearchHostLeg = {
      executionHostId: 'runtime:host-c',
      search: async (req) => {
        seenC.push({ cursor: req.cursor, freshness: req.freshness })
        if (seenC.length === 1) {
          throw new Error('offline')
        }
        return page([])
      }
    }

    const first = await searchAllExecutionHosts(
      { query: 'needle', limit: 2, freshness: 'wait-until-current' },
      [legA, legB, legC]
    )
    if (first.kind !== 'results' || !first.page.cursor) {
      throw new Error('expected paged merged results')
    }
    expect(seenA).toEqual([{ cursor: undefined, freshness: 'wait-until-current' }])
    expect(seenB).toEqual([
      { cursor: undefined, freshness: 'wait-until-current' },
      { cursor: 'b-p2', freshness: undefined }
    ])
    expect(seenC).toEqual([{ cursor: undefined, freshness: 'wait-until-current' }])

    const second = await searchAllExecutionHosts(
      { query: 'needle', limit: 2, freshness: 'wait-until-current', cursor: first.page.cursor },
      [legA, legB, legC]
    )
    expect(second.kind).toBe('results')
    expect(seenA).toEqual([
      { cursor: undefined, freshness: 'wait-until-current' },
      { cursor: 'a-p2', freshness: undefined }
    ])
    expect(seenB).toEqual([
      { cursor: undefined, freshness: 'wait-until-current' },
      { cursor: 'b-p2', freshness: undefined }
    ])
    expect(seenC).toEqual([
      { cursor: undefined, freshness: 'wait-until-current' },
      { cursor: undefined, freshness: undefined }
    ])
  })
})
