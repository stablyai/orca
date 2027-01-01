import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntigravityWorkspaceSearchCache } from '../../ai-vault-search/indexing/session-search-antigravity-workspace-cache'
import type { RootBackfillState } from '../../ai-vault-search/indexing/session-search-antigravity-backfill-cursor'
import * as parseCachePersistence from '../parse-cache/session-parse-cache-persistence'
import { isolatedScanRoots } from '../scanner-fixtures/session-scanner-test-fixtures'
import * as antigravityHistoryPrompt from '../scanners/antigravity/antigravity-history-prompt'
import {
  clearAntigravitySummaryCrossScanCache,
  commitCachedSummaryRead,
  getReusableCachedSummaryDb,
  summaryCrossScanCacheKey
} from '../scanners/antigravity/session-scanner-antigravity-summaries-cross-scan-cache'
import * as summariesDb from '../scanners/antigravity/session-scanner-antigravity-summaries-db'
import {
  clearAntigravitySummaryTitleCache,
  createAntigravitySummaryTitleLookup
} from '../session-titles/session-title-antigravity-summary-titles'
import { SessionScannerIdleMemoryTrim } from './session-scanner-service-result-stream'
import { SessionScannerServiceSearch } from './session-scanner-service-search'

const SESSION_ID = '8e220c47-d64d-47ab-b2df-a7b448c3b21d'
// >50% of ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES (32 MiB) so a second insert evicts itself if parsedIndexBytes was not reset.
const LARGE_TITLE = 'x'.repeat(10 * 1024 * 1024)

let tempRoots: string[] = []

function makeBackfillState(fingerprint: string): RootBackfillState {
  return {
    fingerprint,
    fullComplete: false,
    fullMaxCursor: null,
    fullCursor: '/root/cursor',
    fullWrapPending: false,
    partialFailureSweeps: 0,
    recentCheckedPaths: new Set(['/root/recent'])
  }
}

function makeLargeWorkspaceIndex() {
  return {
    byPrompt: new Map(),
    byId: new Map([['conv-1', '/repo']]),
    hasPromptOnlyEntries: false,
    workspaceUriPathById: new Map(),
    titleById: new Map([['conv-1', LARGE_TITLE]])
  }
}

async function seedSummaryTitleDb(): Promise<{ dbPath: string; transcriptPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'orca-idle-trim-'))
  tempRoots.push(root)
  const dbPath = join(root, 'conversation_summaries.db')
  const transcriptPath = join(
    root,
    'brain',
    SESSION_ID,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
  await writeFile(dbPath, '')
  return { dbPath, transcriptPath }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  clearAntigravitySummaryCrossScanCache()
  clearAntigravitySummaryTitleCache()
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })))
  tempRoots = []
})

describe('SessionScannerIdleMemoryTrim', () => {
  it('idle_trim_clears_antigravity_summary_and_workspace_parsed_index_caches', async () => {
    const { dbPath, transcriptPath } = await seedSummaryTitleDb()
    const readTitlesSpy = vi
      .spyOn(summariesDb, 'readLocalAntigravitySummaryTitles')
      .mockResolvedValue(new Map([[SESSION_ID, 'Cached Title']]))

    const workspaceCache = new AntigravityWorkspaceSearchCache()
    const rootState = makeBackfillState('fp-root')
    const titleState = makeBackfillState('fp-title')
    workspaceCache.setBackfill('/root-a', rootState)
    workspaceCache.titleProgress.setBackfill('/root-b', titleState)
    workspaceCache.indexCache.set('/root-a', 'fp-1', makeLargeWorkspaceIndex())

    const cacheKey = summaryCrossScanCacheKey('workspaces', dbPath)
    const probe = { signature: 'sig-1', newestMtimeMs: 1_000 }
    commitCachedSummaryRead({
      cacheKey,
      probe,
      cached: undefined,
      conversationIds: [SESSION_ID],
      fetchedIds: [SESSION_ID],
      fetched: new Map([[SESSION_ID, '/repo']]),
      hadTransientFailure: false,
      disposed: false
    })

    const request = [{ agent: 'antigravity' as const, sessionId: SESSION_ID, transcriptPath }]
    expect(await createAntigravitySummaryTitleLookup(request)(dbPath, SESSION_ID)).toBe(
      'Cached Title'
    )
    expect(await createAntigravitySummaryTitleLookup(request)(dbPath, SESSION_ID)).toBe(
      'Cached Title'
    )
    expect(readTitlesSpy).toHaveBeenCalledTimes(1)
    expect(getReusableCachedSummaryDb(cacheKey, probe)).toBeDefined()

    vi.useFakeTimers()
    const idleTrim = new SessionScannerIdleMemoryTrim()
    try {
      idleTrim.schedule(
        () => true,
        () => {
          workspaceCache.trimParsedIndexes()
          clearAntigravitySummaryCrossScanCache()
          clearAntigravitySummaryTitleCache()
        }
      )
      vi.advanceTimersByTime(15_000)

      expect(workspaceCache.indexCache.get('/root-a', 'fp-1')).toBeUndefined()
      expect(workspaceCache.getBackfill('/root-a')).toBe(rootState)
      expect(workspaceCache.titleProgress.getBackfill('/root-b')).toBe(titleState)

      const replacement = makeLargeWorkspaceIndex()
      workspaceCache.indexCache.set('/root-c', 'fp-2', replacement)
      expect(workspaceCache.indexCache.get('/root-c', 'fp-2')).toBe(replacement)

      expect(getReusableCachedSummaryDb(cacheKey, probe)).toBeUndefined()

      expect(await createAntigravitySummaryTitleLookup(request)(dbPath, SESSION_ID)).toBe(
        'Cached Title'
      )
      expect(readTitlesSpy).toHaveBeenCalledTimes(2)
    } finally {
      idleTrim.clear()
      workspaceCache.clear()
    }
  })

  it('idle_trim_skips_clearing_when_scanner_is_busy', async () => {
    const { dbPath, transcriptPath } = await seedSummaryTitleDb()
    const readTitlesSpy = vi
      .spyOn(summariesDb, 'readLocalAntigravitySummaryTitles')
      .mockResolvedValue(new Map([[SESSION_ID, 'Cached Title']]))
    const flushSpy = vi.spyOn(parseCachePersistence, 'flushSessionParseCachePersist')

    const workspaceCache = new AntigravityWorkspaceSearchCache()
    const indexed = makeLargeWorkspaceIndex()
    workspaceCache.indexCache.set('/root-a', 'fp-1', indexed)

    const cacheKey = summaryCrossScanCacheKey('workspaces', dbPath)
    const probe = { signature: 'sig-1', newestMtimeMs: 1_000 }
    commitCachedSummaryRead({
      cacheKey,
      probe,
      cached: undefined,
      conversationIds: [SESSION_ID],
      fetchedIds: [SESSION_ID],
      fetched: new Map([[SESSION_ID, '/repo']]),
      hadTransientFailure: false,
      disposed: false
    })

    const request = [{ agent: 'antigravity' as const, sessionId: SESSION_ID, transcriptPath }]
    expect(await createAntigravitySummaryTitleLookup(request)(dbPath, SESSION_ID)).toBe(
      'Cached Title'
    )
    expect(readTitlesSpy).toHaveBeenCalledTimes(1)

    vi.useFakeTimers()
    const idleTrim = new SessionScannerIdleMemoryTrim()
    const onIdleTrim = vi.fn(() => {
      workspaceCache.trimParsedIndexes()
      clearAntigravitySummaryCrossScanCache()
      clearAntigravitySummaryTitleCache()
    })
    try {
      idleTrim.schedule(() => false, onIdleTrim)
      vi.advanceTimersByTime(15_000)

      expect(flushSpy).not.toHaveBeenCalled()
      expect(onIdleTrim).not.toHaveBeenCalled()
      expect(workspaceCache.indexCache.get('/root-a', 'fp-1')).toBe(indexed)
      expect(getReusableCachedSummaryDb(cacheKey, probe)).toBeDefined()
      expect(await createAntigravitySummaryTitleLookup(request)(dbPath, SESSION_ID)).toBe(
        'Cached Title'
      )
      expect(readTitlesSpy).toHaveBeenCalledTimes(1)
    } finally {
      idleTrim.clear()
      workspaceCache.clear()
    }
  })

  it('clears parsed indexes, byte counter, and backfill progress on workspace cache clear', () => {
    const workspaceCache = new AntigravityWorkspaceSearchCache()
    workspaceCache.setBackfill('/root-a', makeBackfillState('fp-root'))
    workspaceCache.titleProgress.setBackfill('/root-b', makeBackfillState('fp-title'))
    workspaceCache.indexCache.set('/root-a', 'fp-1', makeLargeWorkspaceIndex())

    workspaceCache.clear()

    expect(workspaceCache.indexCache.get('/root-a', 'fp-1')).toBeUndefined()
    expect(workspaceCache.getBackfill('/root-a')).toBeUndefined()
    expect(workspaceCache.titleProgress.getBackfill('/root-b')).toBeUndefined()

    const replacement = makeLargeWorkspaceIndex()
    workspaceCache.indexCache.set('/root-c', 'fp-2', replacement)
    expect(workspaceCache.indexCache.get('/root-c', 'fp-2')).toBe(replacement)
    workspaceCache.clear()
  })

  it('forwards trimIdleCaches from SessionScannerServiceSearch to the indexer workspace index cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-idle-trim-chain-'))
    tempRoots.push(root)
    const agHome = join(root, '.gemini', 'antigravity-cli')
    const brainDir = join(agHome, 'brain')
    const databasePath = join(root, 'search', 'index.sqlite')
    const writeTranscript = async (sessionId: string): Promise<void> => {
      const path = join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl')
      await mkdir(dirname(path), { recursive: true })
      await writeFile(
        path,
        `${JSON.stringify({
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-12-01T00:00:00.000Z',
          content: `<USER_REQUEST>hello ${sessionId}</USER_REQUEST>`
        })}\n`
      )
    }
    const id1 = '11111111-1111-4111-8111-111111111111'
    const id2 = '22222222-2222-4222-8222-222222222222'
    const id3 = '33333333-3333-4333-8333-333333333333'
    await writeTranscript(id1)
    await writeFile(
      join(agHome, 'history.jsonl'),
      `${JSON.stringify({
        conversationId: id1,
        display: 'hello',
        workspace: '/repo/one',
        timestamp: '2026-12-01T00:00:00.000Z'
      })}\n`
    )

    const indexSpy = vi.spyOn(antigravityHistoryPrompt, 'indexAntigravityHistory')
    let resolveIdle: (() => void) | null = null
    const nextIdle = (): Promise<void> =>
      new Promise<void>((resolve) => {
        resolveIdle = resolve
      })
    const serviceSearch = new SessionScannerServiceSearch(undefined, (event) => {
      if (event.idle) {
        const done = resolveIdle
        resolveIdle = null
        done?.()
      }
    })
    try {
      const firstIdle = nextIdle()
      await serviceSearch.apply({
        settings: { enabled: true, historyDays: null },
        databasePath,
        roots: { ...isolatedScanRoots(root), antigravityBrainDir: brainDir }
      })
      await firstIdle
      expect(indexSpy).toHaveBeenCalledTimes(1)

      await writeTranscript(id2)
      const secondIdle = nextIdle()
      await serviceSearch.execute({ id: 1, type: 'request', operation: 'searchReconcile' })
      await secondIdle
      expect(indexSpy).toHaveBeenCalledTimes(1)

      serviceSearch.trimIdleCaches()

      await writeTranscript(id3)
      const thirdIdle = nextIdle()
      await serviceSearch.execute({ id: 2, type: 'request', operation: 'searchReconcile' })
      await thirdIdle
      expect(indexSpy).toHaveBeenCalledTimes(2)
    } finally {
      await serviceSearch.close()
    }
  })
})
