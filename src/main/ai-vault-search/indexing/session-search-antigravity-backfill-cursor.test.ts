import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createAntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import type { SessionSearchFileRow } from '../storage/session-search-store-types'
import {
  compareBackfillPath,
  createBackfillChunkCursor,
  selectNextBackfillChunk,
  selectSmallestChunk
} from './session-search-antigravity-backfill-cursor'
import type { AntigravityBackfillStore } from './session-search-antigravity-backfill'
import { backfillAntigravitySessionCwds } from './session-search-antigravity-backfill-columns'
import {
  AntigravityWorkspaceSearchCache,
  antigravityMetadataFingerprint,
  MAX_PARSED_INDEX_BYTES
} from './session-search-antigravity-workspace-cache'

function makeCandidates(
  root: string,
  historyPath: string,
  prefix: string,
  count: number,
  baseMtime: number
) {
  return Array.from({ length: count }, (_, i) => {
    const id = `${prefix}-${String(i).padStart(5, '0')}`
    const filePath = join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
    return {
      agent: 'antigravity' as const,
      file: { path: filePath, mtimeMs: baseMtime + i, modifiedAt: '', sizeBytes: 10 },
      codexHome: null,
      antigravityHistoryPath: historyPath
    }
  })
}

function makeRows(
  candidates: ReturnType<typeof makeCandidates>
): Map<string, SessionSearchFileRow> {
  return new Map(
    candidates.map((c) => [
      c.file.path,
      {
        path: c.file.path,
        identity: null,
        mtimeMs: c.file.mtimeMs,
        sizeBytes: 10,
        state: 'current',
        failCount: 0,
        failedMtimeMs: null,
        cwdMissing: true
      }
    ])
  )
}

function runBackfill(
  overrides: Partial<Parameters<typeof backfillAntigravitySessionCwds>[0]> &
    Pick<
      Parameters<typeof backfillAntigravitySessionCwds>[0],
      'store' | 'candidates' | 'rows' | 'createResolver' | 'full'
    >
) {
  return backfillAntigravitySessionCwds({
    readPaths: new Set(),
    retiredPaths: new Set(),
    sawTransientFailure: () => false,
    ...overrides
  })
}

it('advances past 4096 rows, enforces writer backpressure, retries failed writes, and handles post-complete batches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-ag-backfill-cursor-'))
  try {
    const cursorRoot = join(root, 'cursor-root')
    const cursorHistory = join(cursorRoot, 'history.jsonl')
    await mkdir(cursorRoot, { recursive: true })
    await writeFile(cursorHistory, '')
    const total = 4_600
    const targetIndex = 4_550
    const candidates = makeCandidates(cursorRoot, cursorHistory, 'conv', total, 1_000)
    const rows = makeRows(candidates)
    const cursorCache = new AntigravityWorkspaceSearchCache()
    const applied: [string, string][] = []
    let maxInFlightBatches = 0
    let inFlightBatches = 0
    const fakeStore: AntigravityBackfillStore = {
      retentionCutoff: null,
      acceptingReads: true,
      updateAntigravitySessions: async ({ values: batch }) => {
        inFlightBatches += 1
        maxInFlightBatches = Math.max(maxInFlightBatches, inFlightBatches)
        await Promise.resolve()
        for (const [p, cwd] of batch) {
          applied.push([p, cwd])
          const row = rows.get(p)
          if (row) {
            rows.set(p, { ...row, cwdMissing: false })
          }
        }
        inFlightBatches -= 1
        return true
      }
    }
    const visited = new Set<string>()
    const createCursorResolver = () => ({
      async enrich<T extends { sessionId: string; cwd: string | null }>(session: T): Promise<T> {
        visited.add(session.sessionId)
        return session.sessionId === `conv-${String(targetIndex).padStart(5, '0')}`
          ? { ...session, cwd: '/Users/ada/deep-row' }
          : session
      }
    })
    let passes = 0
    let outOfTime = true
    while (outOfTime && passes < 20) {
      passes += 1
      let admitted = 0
      const res = await backfillAntigravitySessionCwds({
        store: fakeStore,
        candidates,
        rows,
        readPaths: new Set(),
        retiredPaths: new Set(),
        createResolver: createCursorResolver,
        sawTransientFailure: () => false,
        full: true,
        cache: cursorCache,
        overdue: () => ++admitted > 500
      })
      outOfTime = res.outOfTime
    }
    expect(outOfTime).toBe(false)
    expect(visited.size).toBe(total)
    expect(applied).toEqual([[candidates[targetIndex]!.file.path, '/Users/ada/deep-row']])

    // Verify writer backpressure with 1,200 updates -> never more than 1 unacknowledged batch.
    applied.length = 0
    maxInFlightBatches = 0
    const backpressureRows = new Map(rows)
    for (const c of candidates.slice(0, 1_200)) {
      backpressureRows.set(c.file.path, { ...rows.get(c.file.path)!, cwdMissing: true })
    }
    await backfillAntigravitySessionCwds({
      store: fakeStore,
      candidates: candidates.slice(0, 1_200),
      rows: backpressureRows,
      readPaths: new Set(),
      retiredPaths: new Set(),
      createResolver: () => ({
        async enrich<T extends { cwd: string | null }>(session: T): Promise<T> {
          return { ...session, cwd: '/Users/ada/batch' }
        }
      }),
      sawTransientFailure: () => false,
      full: true
    })
    expect(applied.length).toBe(1_200)
    expect(maxInFlightBatches).toBe(1)

    // Failed writes must not advance memo, and pre-elapsed deadlines + post-complete batches still advance.
    let failWrites = true
    const writeRetryCache = new AntigravityWorkspaceSearchCache()
    const retryCandidates = candidates.slice(0, 2)
    const retryRows = makeRows(retryCandidates)
    const retryApplied: string[] = []
    const retryStore: AntigravityBackfillStore = {
      retentionCutoff: null,
      acceptingReads: true,
      updateAntigravitySessions: async ({ values: batch }) => {
        if (failWrites) {
          return false
        }
        for (const [p] of batch) {
          retryApplied.push(p)
          const row = retryRows.get(p)
          if (row) {
            retryRows.set(p, { ...row, cwdMissing: false })
          }
        }
        return true
      }
    }
    const alwaysResolve = () => ({
      async enrich<T extends { cwd: string | null }>(session: T): Promise<T> {
        return { ...session, cwd: '/Users/ada/retry-ok' }
      }
    })
    await runBackfill({
      store: retryStore,
      candidates: retryCandidates,
      rows: retryRows,
      createResolver: alwaysResolve,
      full: true,
      cache: writeRetryCache
    })
    expect(retryApplied).toEqual([])
    failWrites = false
    await runBackfill({
      store: retryStore,
      candidates: retryCandidates,
      rows: retryRows,
      createResolver: alwaysResolve,
      full: true,
      cache: writeRetryCache,
      overdue: () => true
    })
    expect(retryApplied.length).toBe(1)
    await runBackfill({
      store: retryStore,
      candidates: retryCandidates,
      rows: retryRows,
      createResolver: alwaysResolve,
      full: true,
      cache: writeRetryCache
    })
    expect(retryApplied.length).toBe(2)

    const lateBatch = makeCandidates(cursorRoot, cursorHistory, 'late', 4, 9_999).map((c) => ({
      ...c,
      file: { ...c.file, mtimeMs: 9_999 }
    }))
    for (const [k, v] of makeRows(lateBatch)) {
      retryRows.set(k, v)
    }
    const lateVisited: string[] = []
    let lateOutOfTime = true
    let latePasses = 0
    while (lateOutOfTime && latePasses < 10) {
      latePasses += 1
      let admitted = 0
      const res = await backfillAntigravitySessionCwds({
        store: retryStore,
        candidates: [...retryCandidates, ...lateBatch],
        rows: retryRows,
        readPaths: new Set(),
        retiredPaths: new Set(),
        createResolver: () => ({
          async enrich<T extends { sessionId: string; cwd: string | null }>(
            session: T
          ): Promise<T> {
            lateVisited.push(session.sessionId)
            return session
          }
        }),
        sawTransientFailure: () => false,
        full: true,
        cache: writeRetryCache,
        overdue: () => ++admitted > 2
      })
      lateOutOfTime = res.outOfTime
    }
    expect(lateOutOfTime).toBe(false)
    expect(lateVisited).toEqual(['late-00000', 'late-00001', 'late-00002', 'late-00003'])

    // Failed metadata reads are not cached; ACP per-scan memo reads <id>.meta once.
    let transientReadFail = true
    let readAttempts = 0
    let failureNoted = false
    const failIndexCache = new AntigravityWorkspaceSearchCache().indexCache
    const makeFailResolver = () =>
      createAntigravityWorkspaceResolver(
        async (p, onError) => {
          if (p === cursorHistory) {
            readAttempts += 1
            if (transientReadFail) {
              onError?.()
              return null
            }
            return JSON.stringify({
              conversationId: 'meta-retry',
              display: 'hi',
              workspace: '/Users/ada/meta-recovered',
              timestamp: '2026-12-04T09:00:00.000Z'
            })
          }
          return null
        },
        undefined,
        {
          indexCache: failIndexCache,
          fingerprintMetadata: (p) => antigravityMetadataFingerprint(p),
          onMetadataReadFailure: () => {
            failureNoted = true
          }
        }
      )
    const metaTarget = {
      agent: 'antigravity' as const,
      sessionId: 'meta-retry',
      filePath: join(
        cursorRoot,
        'brain',
        'meta-retry',
        '.system_generated',
        'logs',
        'transcript.jsonl'
      ),
      cwd: null
    }
    expect((await makeFailResolver().enrich(metaTarget, cursorHistory)).cwd).toBeNull()
    expect(failureNoted).toBe(true)
    transientReadFail = false
    expect((await makeFailResolver().enrich(metaTarget, cursorHistory)).cwd).toBe(
      '/Users/ada/meta-recovered'
    )
    expect(readAttempts).toBe(2)

    let acpReads = 0
    const acpResolver = createAntigravityWorkspaceResolver(async () => {
      acpReads += 1
      return JSON.stringify({ cwd: '/Users/ada/acp-once' })
    })
    const acpTarget = {
      agent: 'antigravity' as const,
      sessionId: 'acp-once',
      filePath: join(
        root,
        'antigravity-acp',
        'brain',
        'acp-once',
        '.system_generated',
        'logs',
        'transcript.jsonl'
      ),
      cwd: null
    }
    expect(
      (await acpResolver.enrich(acpTarget, join(root, 'antigravity-acp', 'history.jsonl'))).cwd
    ).toBe('/Users/ada/acp-once')
    expect(
      (await acpResolver.enrich(acpTarget, join(root, 'antigravity-acp', 'history.jsonl'))).cwd
    ).toBe('/Users/ada/acp-once')
    expect(acpReads).toBe(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('retains forward cursor progress across metadata churn, skips completed rows before sorting, and bounds cache roots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-ag-backfill-churn-'))
  try {
    const churnRoot = join(root, 'churn-root')
    const churnHistory = join(churnRoot, 'history.jsonl')
    await mkdir(churnRoot, { recursive: true })
    await writeFile(churnHistory, 'v0')
    const churnCount = 1_500
    const churnCandidates = makeCandidates(churnRoot, churnHistory, 'churn', churnCount, 10_000)
    const churnRows = makeRows(churnCandidates)
    const churnCache = new AntigravityWorkspaceSearchCache()
    const distinctVisited = new Set<string>()
    const resolvedLater = new Set<string>()
    let maxPrefetchIds = 0
    const churnStore: AntigravityBackfillStore = {
      retentionCutoff: null,
      acceptingReads: true,
      updateAntigravitySessions: async ({ values: batch }) => {
        for (const [p] of batch) {
          resolvedLater.add(p)
          const row = churnRows.get(p)
          if (row) {
            churnRows.set(p, { ...row, cwdMissing: false })
          }
        }
        return true
      }
    }
    let prefixNowResolvable = false
    for (let pass = 1; pass <= 3; pass += 1) {
      await writeFile(churnHistory, 'x'.repeat(pass * 10))
      let admitted = 0
      await backfillAntigravitySessionCwds({
        store: churnStore,
        candidates: churnCandidates,
        rows: churnRows,
        readPaths: new Set(),
        retiredPaths: new Set(),
        createResolver: (getIds) => ({
          async enrich<T extends { sessionId: string; cwd: string | null }>(
            session: T
          ): Promise<T> {
            const ids = getIds().get(churnHistory)
            if (ids) {
              maxPrefetchIds = Math.max(maxPrefetchIds, ids.size)
            }
            distinctVisited.add(session.sessionId)
            return prefixNowResolvable && session.sessionId === 'churn-00000'
              ? { ...session, cwd: '/Users/ada/wrapped-prefix' }
              : session
          }
        }),
        sawTransientFailure: () => false,
        full: true,
        cache: churnCache,
        overdue: () => ++admitted > 500
      })
    }
    expect(distinctVisited.size).toBe(churnCount)
    expect(maxPrefetchIds).toBeLessThanOrEqual(512)

    prefixNowResolvable = true
    await backfillAntigravitySessionCwds({
      store: churnStore,
      candidates: churnCandidates,
      rows: churnRows,
      readPaths: new Set(),
      retiredPaths: new Set(),
      createResolver: () => ({
        async enrich<T extends { sessionId: string; cwd: string | null }>(session: T): Promise<T> {
          return session.sessionId === 'churn-00000'
            ? { ...session, cwd: '/Users/ada/wrapped-prefix' }
            : session
        }
      }),
      sawTransientFailure: () => false,
      full: true,
      cache: churnCache
    })
    expect(resolvedLater.has(churnCandidates[0]!.file.path)).toBe(true)

    let comparisons = 0
    const sampleItems = Array.from({ length: 2_000 }, (_, i) => ({
      path: `p-${String(1_999 - i).padStart(4, '0')}`
    }))
    const cursor = 'p-1949'
    const selected = selectSmallestChunk(
      sampleItems,
      20,
      (item) => item.path > cursor,
      (left, right) => {
        comparisons += 1
        return compareBackfillPath(left, right)
      }
    )
    expect(selected.map((item) => item.path)).toEqual(
      Array.from({ length: 20 }, (_, i) => `p-${String(1_950 + i).padStart(4, '0')}`)
    )
    expect(comparisons).toBeLessThan(400)

    // Parsed index cache retains 30 small roots and 3 standard ~9 MiB roots without thrashing, evicting over 32 MiB.
    const boundedCache = new AntigravityWorkspaceSearchCache()
    const emptyIndex = {
      byPrompt: new Map(),
      byId: new Map(),
      workspaceUriPathById: new Map(),
      hasPromptOnlyEntries: false
    }
    for (let i = 0; i < 30; i += 1) {
      boundedCache.indexCache.set(`/small-root-${i}/history.jsonl`, 'fp', emptyIndex)
    }
    expect(boundedCache.indexCache.get('/small-root-0/history.jsonl', 'fp')).toBe(emptyIndex)
    const bigIndex = {
      byPrompt: new Map(),
      byId: new Map(
        Array.from({ length: 1_300 }, (_, i) => [`id-${i}`, `/repo-${i}/${'x'.repeat(3_500)}`])
      ),
      workspaceUriPathById: new Map(),
      hasPromptOnlyEntries: false
    }
    boundedCache.indexCache.set('/big-0/history.jsonl', 'fp', bigIndex)
    boundedCache.indexCache.set('/big-1/history.jsonl', 'fp', bigIndex)
    boundedCache.indexCache.set('/big-2/history.jsonl', 'fp', bigIndex)
    expect(boundedCache.indexCache.get('/big-0/history.jsonl', 'fp')).toBe(bigIndex)
    boundedCache.indexCache.set('/big-3/history.jsonl', 'fp', bigIndex)
    expect(boundedCache.indexCache.get('/big-1/history.jsonl', 'fp')).toBeUndefined()
    expect(boundedCache.indexCache.get('/big-3/history.jsonl', 'fp')).toBe(bigIndex)
    expect(MAX_PARSED_INDEX_BYTES).toBe(32 * 1024 * 1024)

    // Multi-chunk single-pass sweep avoids quadratic rescanning (sortedRemainder built once on chunk 2).
    const multiItems = Array.from({ length: 4_000 }, (_, i) => ({
      path: `m-${String(3_999 - i).padStart(4, '0')}`,
      sessionId: `m-${i}`,
      rank: i
    }))
    const multiState = {
      fingerprint: 'fp',
      fullComplete: false,
      fullMaxCursor: null,
      fullCursor: null,
      fullWrapPending: false,
      partialFailureSweeps: 0,
      recentCheckedPaths: new Set<string>()
    }
    const multiCursor = createBackfillChunkCursor()
    let pendingFullCursor: string | null = null
    const multiCollected: string[] = []
    while (true) {
      const chunk = selectNextBackfillChunk(multiItems, multiState, {
        full: true,
        limit: 512,
        pendingFullCursor,
        pendingMaxCursor: null,
        cursor: multiCursor
      })
      if (chunk.length === 0) {
        break
      }
      for (const item of chunk) {
        multiCollected.push(item.path)
        pendingFullCursor = item.path
      }
    }
    expect(multiCollected.length).toBe(4_000)
    expect(multiCollected[0]).toBe('m-0000')
    expect(multiCollected[3_999]).toBe('m-3999')
    expect(multiCursor.sortedRemainder?.length).toBe(4_000 - 512)

    // Readable resolutions still persist past an earlier unresolved row when optional metadata fails.
    const partialApplied: (readonly [string, string])[] = []
    const partialCandidates = makeCandidates(churnRoot, churnHistory, 'partial', 2, 20_000)
    const partialCache = new AntigravityWorkspaceSearchCache()
    await backfillAntigravitySessionCwds({
      store: {
        retentionCutoff: null,
        acceptingReads: true,
        updateAntigravitySessions: async ({ values: batch }) => {
          partialApplied.push(...batch)
          return true
        }
      },
      candidates: partialCandidates,
      rows: makeRows(partialCandidates),
      readPaths: new Set(),
      retiredPaths: new Set(),
      createResolver: () => ({
        async enrich<T extends { sessionId: string; cwd: string | null }>(session: T): Promise<T> {
          return session.sessionId === 'partial-00001'
            ? { ...session, cwd: '/Users/ada/from-readable-summary' }
            : session
        }
      }),
      sawTransientFailure: () => true,
      sawSummaryFailure: () => false,
      full: true,
      cache: partialCache
    })
    expect(partialApplied).toEqual([
      [partialCandidates[1]!.file.path, '/Users/ada/from-readable-summary']
    ])
    expect(partialCache.getBackfill(churnHistory)?.fullComplete).toBe(false)

    // After fullComplete, a recent-only pass seeing rank 3 must not skip an older rank 2 on the next full sweep.
    const gapCache = new AntigravityWorkspaceSearchCache()
    const gapCandidates = makeCandidates(churnRoot, churnHistory, 'gap', 3, 30_000)
    const gapRows = makeRows(gapCandidates)
    gapCandidates.forEach((c, idx) =>
      gapRows.set(c.file.path, { ...gapRows.get(c.file.path)!, sessionRowId: idx + 1 })
    )
    const gapVisited: string[] = []
    const gapStore: AntigravityBackfillStore = {
      retentionCutoff: null,
      acceptingReads: true,
      updateAntigravitySessions: async () => true
    }
    const runPass = (overrides: Omit<Parameters<typeof runBackfill>[0], 'store'>) =>
      runBackfill({ store: gapStore, ...overrides })
    const gapResolver = () => ({
      async enrich<T extends { sessionId: string; cwd: string | null }>(session: T): Promise<T> {
        gapVisited.push(session.sessionId)
        return session
      }
    })
    await runPass({
      candidates: [gapCandidates[0]!],
      rows: gapRows,
      createResolver: gapResolver,
      full: true,
      cache: gapCache
    })
    await runPass({
      candidates: [gapCandidates[2]!],
      rows: gapRows,
      createResolver: gapResolver,
      full: false,
      cache: gapCache
    })
    gapVisited.length = 0
    await runPass({
      candidates: gapCandidates,
      rows: gapRows,
      createResolver: gapResolver,
      full: true,
      cache: gapCache
    })
    expect(gapVisited).toEqual(['gap-00001'])

    // Active read with optional metadata failure must preserve in-flight fullCursor instead of resetting to row 0.
    const activeCache = new AntigravityWorkspaceSearchCache()
    const activeCandidates = makeCandidates(churnRoot, churnHistory, 'active', 20, 40_000)
    const activeRows = makeRows(activeCandidates)
    const activeVisited = new Set<string>()
    for (let pass = 0; pass < 3; pass += 1) {
      let admitted = 0
      await runPass({
        candidates: activeCandidates,
        rows: activeRows,
        readPaths: new Set([activeCandidates[19]!.file.path]),
        createResolver: () => ({
          async enrich<T extends { sessionId: string; cwd: string | null }>(
            session: T
          ): Promise<T> {
            activeVisited.add(session.sessionId)
            return session
          }
        }),
        sawTransientFailure: () => true,
        sawSummaryFailure: () => false,
        full: true,
        cache: activeCache,
        overdue: () => ++admitted > 5
      })
    }
    expect(activeVisited.size).toBe(15)

    // Persistent optional metadata failure settles after one retry sweep and stays settled across active reads.
    let persistentVisits = 0
    for (let pass = 0; pass < 3; pass += 1) {
      await runPass({
        candidates: partialCandidates,
        rows: makeRows(partialCandidates),
        readPaths: pass === 2 ? new Set([partialCandidates[1]!.file.path]) : new Set(),
        createResolver: () => ({
          async enrich<T extends { cwd: string | null }>(session: T): Promise<T> {
            persistentVisits += 1
            return session
          }
        }),
        sawTransientFailure: () => true,
        sawSummaryFailure: () => false,
        full: true,
        cache: partialCache
      })
    }
    expect(persistentVisits).toBe(2)

    // Pre-expired deadline + persistent optional metadata failure still settles instead of looping forever.
    const expiredFailCache = new AntigravityWorkspaceSearchCache()
    const expiredFailCandidates = makeCandidates(churnRoot, churnHistory, 'expfail', 2, 45_000)
    const expiredFailRows = makeRows(expiredFailCandidates)
    const noopResolver = () => ({
      async enrich<T extends { cwd: string | null }>(session: T): Promise<T> {
        return session
      }
    })
    let expiredOutOfTime = true
    for (let p = 0; p < 10 && !expiredFailCache.getBackfill(churnHistory)?.fullComplete; p += 1) {
      expiredOutOfTime = (
        await runPass({
          candidates: expiredFailCandidates,
          rows: expiredFailRows,
          createResolver: noopResolver,
          sawTransientFailure: () => true,
          sawSummaryFailure: () => false,
          full: true,
          cache: expiredFailCache,
          overdue: () => true
        })
      ).outOfTime
    }
    expect(expiredOutOfTime).toBe(false)
    expect(expiredFailCache.getBackfill(churnHistory)?.fullComplete).toBe(true)

    // 60 active roots retain completion across sweeps without LRU eviction thrashing.
    const manyRootsCache = new AntigravityWorkspaceSearchCache()
    const manyCandidates: ReturnType<typeof makeCandidates> = []
    for (let r = 0; r < 60; r += 1) {
      const rDir = join(root, `many-root-${r}`)
      const rHistory = join(rDir, 'history.jsonl')
      await mkdir(rDir, { recursive: true })
      await writeFile(rHistory, 'ok')
      manyCandidates.push(...makeCandidates(rDir, rHistory, `r${r}`, 1, 50_000 + r))
    }
    const manyRows = makeRows(manyCandidates)
    let manyVisits = 0
    const manyResolver = () => ({
      async enrich<T extends { cwd: string | null }>(session: T): Promise<T> {
        manyVisits += 1
        return session
      }
    })
    await runPass({
      candidates: manyCandidates,
      rows: manyRows,
      createResolver: manyResolver,
      full: true,
      cache: manyRootsCache
    })
    expect(manyVisits).toBe(60)
    manyVisits = 0
    await runPass({
      candidates: manyCandidates,
      rows: manyRows,
      createResolver: manyResolver,
      full: true,
      cache: manyRootsCache
    })
    expect(manyVisits).toBe(0)

    // Failed summary attempts across multiple roots count toward deadline admission, and rotate past failing roots.
    const rotateCache = new AntigravityWorkspaceSearchCache()
    const threeRoots = manyCandidates.slice(0, 3)
    const threeRows = makeRows(threeRoots)
    const attemptedRoots: string[] = []
    for (let pass = 0; pass < 3; pass += 1) {
      const res = await runPass({
        candidates: threeRoots,
        rows: threeRows,
        createResolver: () => ({
          async enrich<T extends { sessionId: string; cwd: string | null }>(
            session: T,
            historyPath: string
          ): Promise<T> {
            attemptedRoots.push(historyPath)
            return historyPath === threeRoots[0]!.antigravityHistoryPath
              ? session
              : { ...session, cwd: '/Users/ada/healthy-sibling' }
          }
        }),
        sawTransientFailure: (hp) => hp === threeRoots[0]!.antigravityHistoryPath,
        sawSummaryFailure: () => false,
        full: true,
        cache: rotateCache,
        overdue: () => true
      })
      expect(res.outOfTime).toBe(true)
    }
    expect(new Set(attemptedRoots).size).toBe(3)

    // Scan-local resolver retains 3 standard ~7.5 MiB roots without thrashing and evicts older roots over 32 MiB.
    const bigHistory = Array.from({ length: 1_100 }, (_, i) =>
      JSON.stringify({
        display: 'same prompt',
        workspace: `/Users/ada/p-${i}/${'w'.repeat(3_500)}`,
        timestamp: '2026-12-04T09:00:00.000Z'
      })
    ).join('\n')
    let bigHistoryReads = 0
    const scanBoundedResolver = createAntigravityWorkspaceResolver(
      async (p) => {
        if (p.endsWith('history.jsonl')) {
          bigHistoryReads += 1
          return bigHistory
        }
        return null
      },
      undefined,
      { maxRetainedIndexBytes: MAX_PARSED_INDEX_BYTES }
    )
    for (const r of [0, 1, 2, 0, 1, 2]) {
      await scanBoundedResolver.enrich(
        {
          agent: 'antigravity',
          sessionId: `s-${r}`,
          filePath: `/big-scan-${r}/brain/s-${r}/.system_generated/logs/transcript.jsonl`,
          cwd: null
        },
        `/big-scan-${r}/history.jsonl`
      )
    }
    expect(bigHistoryReads).toBe(3)
    for (const r of [3, 4, 0]) {
      await scanBoundedResolver.enrich(
        {
          agent: 'antigravity',
          sessionId: `s-${r}`,
          filePath: `/big-scan-${r}/brain/s-${r}/.system_generated/logs/transcript.jsonl`,
          cwd: null
        },
        `/big-scan-${r}/history.jsonl`
      )
    }
    expect(bigHistoryReads).toBe(6)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
