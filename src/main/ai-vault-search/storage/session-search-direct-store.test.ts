import '../worker/session-search-worker.test-fixture'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AiVaultSearchRequestSchema } from '../../../shared/ai-vault/search/ai-vault-search-contract'
import { parseAiVaultSearchRequest } from '../../../shared/ai-vault/search/ai-vault-search-request-parse'
import { SessionScannerServiceSearch } from '../../ai-vault/scan-service/session-scanner-service-search'
import {
  openSessionSearchIndexerHarness,
  writeClaudeTranscript,
  type SessionSearchIndexerHarness
} from '../indexing/session-search-indexer-test-fixture'
import {
  decodeRankedSessionSearchCursor,
  encodeRankedSessionSearchCursor
} from '../query/session-search-ranked-cursor'
import { SessionSearchInstance } from '../session-search-instance'
import { SessionSearchDirectStore } from './session-search-direct-store'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

describe('in-process session search writer and service invariants', () => {
  it('indexes directly in-process, tracks O(1) message counts, and avoids resurrecting fenced writes as failed', async () => {
    const harness: SessionSearchIndexerHarness =
      await openSessionSearchIndexerHarness('orca-direct-search')
    cleanups.push(() => harness.cleanup())

    const transcriptPath = join(harness.claudeProjectDir, 'direct-session.jsonl')
    await writeClaudeTranscript(
      transcriptPath,
      ['investigate quantum_zebra_token memory regression'],
      'direct-session'
    )

    let createdStore: SessionSearchDirectStore | null = null
    const settledStatuses: string[] = []
    const instance = new SessionSearchInstance({
      databasePath: harness.databasePath,
      roots: harness.roots,
      createStore: ({ databasePath, onError, onInvalidated }) => {
        createdStore = new SessionSearchDirectStore(databasePath, onError, onInvalidated)
        return createdStore
      },
      reconcileIntervalMs: 60_000,
      onStatusSettled: (status) => settledStatuses.push(status.phase)
    })
    cleanups.push(() => instance.close())

    await instance.apply({ enabled: true, historyDays: null })
    await instance.settled()

    expect(settledStatuses).toContain('current')
    const status = await instance.status()
    expect(status.phase).toBe('current')
    expect(status.filesIndexed).toBe(1)
    expect(status.messagesIndexed).toBeGreaterThan(0)

    const found = await instance.search({ query: 'quantum_zebra_token', limit: 10 })
    expect(found.kind).toBe('results')
    if (found.kind === 'results') {
      expect(found.hits).toHaveLength(1)
      expect(found.hits[0]?.sessionId).toBe('direct-session')
    }

    // A write fenced by concurrent file deletion must report cancelled so the consumer never marks it failed.
    const fixedMtimeMs = 1_740_000_000_000
    const write = createdStore!.beginWrite(
      {
        agent: 'claude',
        codexHome: null,
        file: {
          path: transcriptPath,
          mtimeMs: fixedMtimeMs,
          modifiedAt: new Date(fixedMtimeMs).toISOString(),
          sizeBytes: 128
        }
      },
      'replace',
      0
    )
    expect(write).not.toBeNull()
    createdStore!.removeFile(transcriptPath)
    expect(write!.commit({ session: null, byteOffset: 0, incomplete: false })).toBe(false)
    expect(write!.cancelled?.()).toBe(true)
    expect(createdStore!.stateCounts().messages).toBe(0)
  })

  it('awaits cold-start apply before running searchSessions so cold wakes never return not-ready', async () => {
    const harness: SessionSearchIndexerHarness =
      await openSessionSearchIndexerHarness('orca-cold-wake')
    cleanups.push(() => harness.cleanup())

    const transcriptPath = join(harness.claudeProjectDir, 'cold-session.jsonl')
    await writeClaudeTranscript(
      transcriptPath,
      ['find cold_wake_emerald_needle right after wake'],
      'cold-session'
    )

    const states: { idle: boolean; epoch: number }[] = []
    const search = new SessionScannerServiceSearch(undefined, ({ idle, epoch }) => {
      states.push({ idle, epoch })
    })
    cleanups.push(() => search.close())

    // Mirror entry.ts: fire apply() without awaiting, then immediately issue concurrent searchSessions.
    void search.apply({
      databasePath: harness.databasePath,
      roots: harness.roots,
      settings: { enabled: true, historyDays: null },
      epoch: 7
    })
    const [resultA, resultB] = await Promise.all([
      search.execute({
        type: 'request',
        id: 1,
        operation: 'searchSessions',
        request: { query: 'cold_wake_emerald_needle', limit: 10 }
      }),
      search.execute({
        type: 'request',
        id: 2,
        operation: 'searchSessions',
        request: { query: 'cold_wake_emerald_needle', limit: 10 }
      })
    ])
    for (const result of [resultA, resultB]) {
      expect(result.operation).toBe('searchSessions')
      if (result.operation === 'searchSessions') {
        expect(result.value.kind).toBe('results')
        if (result.value.kind === 'results') {
          expect(result.value.hits).toHaveLength(1)
          expect(result.value.hits[0]?.sessionId).toBe('cold-session')
        }
      }
    }
    expect(states.some((s) => s.epoch === 7 && s.idle)).toBe(true)

    // Warm DB cold wake (recentBeforeInitialSweep): a file added while retired is found immediately.
    await search.close()
    await writeClaudeTranscript(
      join(harness.claudeProjectDir, 'warm-wake-session.jsonl'),
      ['find warm_wake_sapphire_needle written while retired'],
      'warm-wake-session'
    )
    const wakeSearch = new SessionScannerServiceSearch()
    cleanups.push(() => wakeSearch.close())
    void wakeSearch.apply({
      databasePath: harness.databasePath,
      roots: harness.roots,
      settings: { enabled: true, historyDays: null },
      epoch: 8
    })
    const warmResult = await wakeSearch.execute({
      type: 'request',
      id: 3,
      operation: 'searchSessions',
      request: { query: 'warm_wake_sapphire_needle', limit: 10 }
    })
    expect(warmResult.operation).toBe('searchSessions')
    if (warmResult.operation === 'searchSessions') {
      expect(warmResult.value.kind).toBe('results')
      if (warmResult.value.kind === 'results') {
        expect(warmResult.value.hits).toHaveLength(1)
        expect(warmResult.value.hits[0]?.sessionId).toBe('warm-wake-session')
      }
    }
  })

  it('keeps zod-free request parsing and ranked cursor decoding equivalent to schema rules', () => {
    const raw = {
      query: 'memory budget',
      scope: 'conversation',
      freshness: 'indexed',
      limit: 500,
      filters: {
        agents: ['claude'],
        since: '2026-01-01T00:00:00.1234Z',
        sort: 'relevance'
      },
      namedSessions: [{ agent: 'claude', sessionId: 'named-session', extraIgnoredField: true }],
      titles: false,
      extraIgnoredField: true
    }
    expect(parseAiVaultSearchRequest(raw)).toEqual(AiVaultSearchRequestSchema.parse(raw))
    expect(() =>
      parseAiVaultSearchRequest({
        query: 'x',
        within: { kind: 'project', projectKey: 'repo' },
        filters: { scopePaths: ['/repo'] }
      })
    ).toThrow(/either a scope identity or explicit scope paths/)
    expect(() =>
      parseAiVaultSearchRequest({ query: 'x', filters: { since: '2026-02-29T00:00:00Z' } })
    ).toThrow()
    expect(() =>
      parseAiVaultSearchRequest({ query: 'x', filters: { since: '2026-01-01T24:00:00Z' } })
    ).toThrow()
    expect(() =>
      parseAiVaultSearchRequest({ query: 'x', limit: Number.POSITIVE_INFINITY })
    ).toThrow()
    // Sparse array holes must fail just like Zod string-array validation.
    const sparseAgents: string[] = ['claude']
    sparseAgents.length = 2
    expect(() =>
      parseAiVaultSearchRequest({ query: 'x', filters: { agents: sparseAgents } })
    ).toThrow()

    const encoded = encodeRankedSessionSearchCursor({
      v: 2,
      i: 'inc-1',
      g: 4,
      r: 7,
      k: 'key-1',
      o: 0,
      hits: [{ s: 1, m: 2, score: 1.5, d: 1 }],
      retrieval: {
        route: 'and',
        plan: { literal: false, truncated: false, terms: ['a'], body: ['a'], phrase: [] }
      },
      incomplete: false,
      queryTruncated: false
    })
    expect(decodeRankedSessionSearchCursor(encoded, 4, 7, 'key-1', 'inc-1')?.hits).toHaveLength(1)
    expect(() => decodeRankedSessionSearchCursor('ss2.not-json', 4, 7, 'key-1', 'inc-1')).toThrow()
  })

  it('commits oversized anonymous reads in deferred slices without duplicating rows under concurrent staging pressure', async () => {
    const harness: SessionSearchIndexerHarness =
      await openSessionSearchIndexerHarness('orca-deferred-commit')
    cleanups.push(() => harness.cleanup())

    const store = new SessionSearchDirectStore(harness.databasePath, (error) => {
      throw error
    })
    cleanups.push(async () => {
      store.close()
      await store.retired()
    })
    await store.prepare()

    const fixedMtimeMs = 1_740_000_000_000
    const makeCandidate = (name: string) => ({
      agent: 'claude' as const,
      codexHome: null,
      file: {
        path: join(harness.claudeProjectDir, name),
        mtimeMs: fixedMtimeMs,
        modifiedAt: new Date(fixedMtimeMs).toISOString(),
        sizeBytes: 700_000
      }
    })
    const candA = makeCandidate('anon-large.jsonl')
    const payload = 'a'.repeat(7_500)
    const tripBudget = (prefix: string, handleCount: number): void => {
      const pressure = Array.from({ length: handleCount }, (_, i) =>
        store.beginWrite(makeCandidate(`${prefix}-${i}.jsonl`), 'replace', 0)!
      )
      for (const handle of pressure) {
        for (let i = 0; i < 34; i++) {
          handle.add({ role: 'assistant', text: payload, timestamp: null })
        }
      }
      for (const handle of pressure) {
        handle.discard()
      }
    }

    // Spill 20 rows of anonymous writeA via shared budget pressure, then stage 30 more resident rows.
    const writeA = store.beginWrite(candA, 'replace', 0)!
    for (let i = 0; i < 20; i++) {
      writeA.add({ role: 'user', text: `row_${i} ${payload}`, timestamp: null })
    }
    tripBudget('pre', 4)
    for (let i = 20; i < 50; i++) {
      writeA.add({ role: 'user', text: `row_${i} ${payload}`, timestamp: null })
    }
    expect(
      writeA.commit({
        session: {
          id: 'claude:anon-large',
          executionHostId: 'local',
          agent: 'claude',
          sessionId: 'anon-large',
          filePath: candA.file.path,
          codexHome: null,
          title: 'Large anonymous',
          cwd: '/repo',
          branch: null,
          model: null,
          createdAt: null,
          updatedAt: new Date(fixedMtimeMs).toISOString(),
          modifiedAt: new Date(fixedMtimeMs).toISOString(),
          messageCount: 50,
          totalTokens: 0,
          previewMessages: [],
          queuedMessageCount: 0,
          subagentTranscriptCount: 0,
          resumeCommand: '',
          subagent: null
        },
        byteOffset: 700_000,
        incomplete: false
      })
    ).toBe(true)
    writeA.discard()

    // Let deferred commit drain slice 1 and park on setImmediate mid-pending, then trip the 2 MB budget.
    for (let i = 0; i < 20; i++) {
      await Promise.resolve()
    }
    tripBudget('mid', 5)

    await store.flush()
    expect(store.stateCounts().messages).toBe(50)
  })
})
