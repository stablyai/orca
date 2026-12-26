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
import type { AiVaultSearchResponse } from '../../../../shared/ai-vault/search/ai-vault-search-types'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  searchSessionService,
  setSessionSearchService
} from '../../../ai-vault-search/session-search-service-registry'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'
import {
  finalizeUnprojectedSearchResponse,
  OPENS_EVERY_STRUCTURED_CHAT,
  searchWithStructuredOwners
} from '../../structured-sessions/structured-session-ownership'
import { installChats } from '../../structured-sessions/structured-session-ownership.test-support'
import { resetTranscriptConsumersForTests } from '../../transcripts/session-transcript-consumers'
import { orcaJournalDiscoveries } from './session-scanner-orca-journal-sources'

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

  it('retains placed group-room member journal rows while excluding unrelated sibling workspaces', async () => {
    const dbPath = '/tmp/agent-sessions.sqlite'
    const memberSessionId = 'bot-group-member-11111111-2222-4333-8444-555555555555'
    const siblingSessionId = 'sibling-chat-1'
    const unownedSessionId = 'unowned-chat-1'
    const discoveries = await orcaJournalDiscoveries(
      {
        scopePaths: ['/path/to/group'],
        scopeOnly: true,
        scopeWorkspaceId: 'folder:group-home',
        scopeWorkspaceSharesPath: true,
        scopeOwnedSessionKeys: [`devin\0${memberSessionId}`],
        scopePlacedSessionKeys: [`devin\0${memberSessionId}`]
      },
      10,
      [],
      [],
      undefined,
      {
        status: 'ready',
        dbPath,
        rootDir: '/tmp',
        dbIssues: [],
        rows: [
          {
            sessionId: memberSessionId,
            nativeId: null,
            agent: 'devin',
            workspaceId: 'folder:bot-home',
            cwd: '/path/to/bot',
            mtimeMs: 3,
            lastSequence: 1
          },
          {
            sessionId: siblingSessionId,
            nativeId: null,
            agent: 'devin',
            workspaceId: 'folder:sibling',
            cwd: '/path/to/group',
            mtimeMs: 2,
            lastSequence: 1
          },
          {
            sessionId: unownedSessionId,
            nativeId: null,
            agent: 'devin',
            workspaceId: null,
            cwd: '/path/to/group',
            mtimeMs: 1,
            lastSequence: 1
          }
        ]
      }
    )

    expect(discoveries.flatMap((d) => d.files.map((f) => f.path))).toEqual([
      `${dbPath}#orca-journal:${memberSessionId}`
    ])
  })
})
