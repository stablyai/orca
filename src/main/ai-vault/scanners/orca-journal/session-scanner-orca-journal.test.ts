import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./session-scanner-orca-journal-worker', async (importOriginal) =>
  (await import('./session-scanner-orca-journal-worker.test-fixture')).realOrcaJournalWorker(
    await importOriginal()
  )
)
import {
  nativePathsCoverSession,
  nativeSearchableCoverage
} from './session-scanner-orca-journal-coverage'
import { disposeRealOrcaJournalWorker } from './session-scanner-orca-journal-worker.test-fixture'
import type { AiVaultSearchResponse } from '#shared/ai-vault/search/ai-vault-search-types'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createChildSessionSearchService } from '../../../ai-vault-search/session-search-child-service'
import {
  searchSessionService,
  setSessionSearchService
} from '../../../ai-vault-search/session-search-service-registry'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  finalizeUnprojectedSearchResponse,
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from '../../structured-sessions/structured-session-ownership'
import { installChats } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { orcaJournalDiscoveries } from './session-scanner-orca-journal-sources'
import { parseOrcaJournalSqliteSession } from './session-scanner-orca-journal-sqlite-read'
import { makeRecord, seedJournalDb } from './session-scanner-orca-journal-seed.test-fixture'

describe('Orca journal session scanner & search indexing', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-journal-scanner-'))
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
  })

  afterEach(async () => {
    resetSessionParseCacheForTests()
    resetTranscriptConsumersForTests()
    setStructuredAgentSessionHost(null)
    await rm(root, { recursive: true, force: true })
  })

  afterAll(disposeRealOrcaJournalWorker)

  it('covers a transcript in a folder named C# and matches a SQLite row by its exact id', () => {
    const { indexByAgent } = nativeSearchableCoverage(
      [],
      Infinity,
      new Map([
        ['pi', ['/Users/a/.pi/agent/sessions/--Users-a-C#-app--/2026-05-01_ses_123.jsonl']],
        ['opencode', ['/Users/a/C#/opencode.db#ses_789']]
      ])
    )
    expect(nativePathsCoverSession(indexByAgent.get('pi'), 'ses_123')).toBe(true)
    expect(nativePathsCoverSession(indexByAgent.get('opencode'), 'ses_789')).toBe(true)
    expect(nativePathsCoverSession(indexByAgent.get('opencode'), 'ses_7')).toBe(false)
  })

  it('suppresses unowned and unprojected Orca journal hits before relay redaction strips filePath', async () => {
    const dbPath = '/tmp/agent-sessions.sqlite'
    const journalPath = `${dbPath}#orca-journal:orca-mobile-deleted`
    const nativePath = '/tmp/.claude/projects/ws/native-1.jsonl'
    const rawResponse: AiVaultSearchResponse = {
      kind: 'results',
      hits: [
        {
          agent: 'devin',
          sessionId: 'orca-mobile-deleted',
          title: 'Deleted journal chat',
          cwd: '/tmp/ws',
          branch: null,
          updatedAt: '2026-11-30T00:01:00.000Z',
          messageCount: 2,
          score: 1,
          source: { presence: 'present', filePath: journalPath },
          evidence: { snippet: 'secret deleted snippet', role: 'user', timestamp: null },
          resumeCommand: ''
        },
        {
          agent: 'claude',
          sessionId: 'native-1',
          title: 'Regular native chat',
          cwd: '/tmp/ws',
          branch: null,
          updatedAt: '2026-11-30T00:01:00.000Z',
          messageCount: 4,
          score: 0.9,
          source: { presence: 'present', filePath: nativePath },
          evidence: { snippet: 'regular native snippet', role: 'user', timestamp: null },
          resumeCommand: 'claude --resume native-1'
        }
      ],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }

    setSessionSearchService({
      search: async () => rawResponse,
      status: async () => {
        throw new Error('unused')
      },
      reconcile: async () => undefined
    })
    try {
      installChats([])
      const unredacted = searchSessionService({ query: 'snippet' }, 'relay', undefined, {
        redact: false
      })
      const mobileProjected = await searchWithStructuredOwners(() => unredacted, {
        query: 'snippet',
        transport: 'relay',
        opensChat: OPENS_EVERY_STRUCTURED_CHAT
      })
      expect(mobileProjected.kind).toBe('results')
      if (mobileProjected.kind === 'results') {
        expect(mobileProjected.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(mobileProjected.hits[0]?.source.filePath).toBeUndefined()
        expect(mobileProjected.hits[0]?.resumeCommand).toBeUndefined()
      }

      // When ownership host installation fails or a client skips projection, journal hits stay hidden.
      const hostFailed = await searchWithStructuredOwners(
        () => searchSessionService({ query: 'snippet' }, 'relay', undefined, { redact: false }),
        {
          query: 'snippet',
          ensureHost: async () => {
            throw new Error('host unavailable')
          },
          transport: 'relay',
          opensChat: OPENS_EVERY_STRUCTURED_CHAT
        }
      )
      expect(hostFailed.kind).toBe('results')
      if (hostFailed.kind === 'results') {
        expect(hostFailed.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(hostFailed.hits[0]?.source.filePath).toBeUndefined()
      }

      const unprojected = finalizeUnprojectedSearchResponse(rawResponse, 'relay')
      expect(unprojected.kind).toBe('results')
      if (unprojected.kind === 'results') {
        expect(unprojected.hits.map((hit) => hit.sessionId)).toEqual(['native-1'])
        expect(unprojected.hits[0]?.source.filePath).toBeUndefined()
      }
    } finally {
      setSessionSearchService(null)
    }
  })

  it('discovers, parses, projects ownership, and gates search results for custom ACP chats', async () => {
    const dbPath = join(root, 'agent-session-domain.db')
    const record = makeRecord({
      sessionId: 'orca-custom-acp-1',
      provider: 'my-custom-acp',
      workspaceId: 'ws-custom',
      launchDirectory: '/tmp/custom-ws',
      conversationName: 'Custom ACP rollout',
      handle: { transport: 'acp', agent: 'my-custom-acp', nativeId: 'native-custom-1' }
    })
    seedJournalDb(dbPath, [
      {
        record,
        lastActivityAt: 1_775_000_005_000,
        lastSequence: 2,
        messages: [
          {
            itemId: 'item-1',
            ordinal: 1,
            role: 'user',
            text: 'Verify custom ACP history indexing'
          },
          {
            itemId: 'item-2',
            ordinal: 2,
            role: 'assistant',
            text: 'Indexed cleanly in AI Vault'
          }
        ]
      }
    ])

    const discoveries = await orcaJournalDiscoveries({ orcaJournalDbPath: dbPath }, 50, [], [])
    const customDiscovery = discoveries.find((entry) => entry.agent === 'my-custom-acp')
    expect(customDiscovery?.files).toHaveLength(1)

    const parsed = parseOrcaJournalSqliteSession({
      dbPath,
      orcaSessionId: record.sessionId,
      platform: process.platform
    })
    expect(parsed?.agent).toBe('my-custom-acp')
    expect(parsed?.title).toBe('Custom ACP rollout')
    expect(parsed?.messageCount).toBe(2)

    installChats([record])
    const projected = projectStructuredAiVaultSessions(
      { sessions: parsed ? [parsed] : [], issues: [], scannedAt: '2026-11-30T00:01:00.000Z' },
      OPENS_EVERY_STRUCTURED_CHAT
    )
    expect(projected.sessions).toHaveLength(1)
    expect(projected.sessions[0]?.structuredSession).toEqual({
      sessionId: record.sessionId,
      workspaceId: 'ws-custom'
    })

    const rawResponse: AiVaultSearchResponse = {
      kind: 'results',
      hits: [
        {
          agent: 'my-custom-acp',
          sessionId: 'native-custom-1',
          title: 'Custom ACP rollout',
          cwd: '/tmp/custom-ws',
          branch: null,
          updatedAt: '2026-11-30T00:01:00.000Z',
          messageCount: 2,
          score: 1,
          source: { presence: 'present', filePath: `${dbPath}#orca-journal:${record.sessionId}` },
          evidence: {
            snippet: 'Verify custom ACP history indexing',
            role: 'user',
            timestamp: null
          },
          resumeCommand: ''
        }
      ],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }
    setSessionSearchService({
      search: async () => rawResponse,
      status: async () => {
        throw new Error('unused')
      },
      reconcile: async () => undefined
    })
    try {
      const ipcResult = await searchSessionService({ query: 'custom ACP' }, 'ipc')
      expect(ipcResult.kind).toBe('results')
      if (ipcResult.kind === 'results') {
        expect(ipcResult.hits.map((hit) => hit.agent)).toEqual(['my-custom-acp'])
      }

      const legacyRemote = await searchSessionService({ query: 'custom ACP' }, 'relay')
      expect(legacyRemote.kind).toBe('results')
      if (legacyRemote.kind === 'results') {
        expect(legacyRemote.hits).toEqual([])
      }

      const modernRemote = await searchSessionService(
        { query: 'custom ACP', supportsCustomAcpHistory: true },
        'relay'
      )
      expect(modernRemote.kind).toBe('results')
      if (modernRemote.kind === 'results') {
        expect(modernRemote.hits.map((hit) => hit.agent)).toEqual(['my-custom-acp'])
      }
    } finally {
      setSessionSearchService(null)
    }
  })

  it('aborts timed-out reconciles and fails closed on child reconcile error', async () => {
    const rawResponse: AiVaultSearchResponse = {
      kind: 'results',
      hits: [],
      page: { cursor: null, hasMore: false },
      generation: 1,
      truncated: { candidates: false, snippets: 0, query: false, freshness: false },
      durationMs: 1
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let reconcileSignal: AbortSignal | undefined
      setSessionSearchService({
        search: async () => rawResponse,
        status: async () => {
          throw new Error('unused')
        },
        reconcile: (signal) => {
          reconcileSignal = signal
          return new Promise<void>(() => undefined)
        }
      })
      const timedOutPending = searchSessionService(
        { query: 'needle', freshness: 'wait-until-current' },
        'ipc',
        20
      )
      await vi.advanceTimersByTimeAsync(20)
      const timedOut = await timedOutPending
      expect(reconcileSignal?.aborted).toBe(true)
      expect(timedOut).toMatchObject({ kind: 'results', truncated: { freshness: true } })

      setSessionSearchService(
        createChildSessionSearchService({
          search: async () => rawResponse,
          status: async () => {
            throw new Error('unused')
          },
          reconcile: async () => {
            throw new Error('scanner child failed')
          }
        })
      )
      const failed = await searchSessionService(
        { query: 'needle', freshness: 'wait-until-current' },
        'ipc'
      )
      expect(failed).toMatchObject({ kind: 'results', truncated: { freshness: true } })
    } finally {
      setSessionSearchService(null)
      vi.useRealTimers()
    }
  })
})
