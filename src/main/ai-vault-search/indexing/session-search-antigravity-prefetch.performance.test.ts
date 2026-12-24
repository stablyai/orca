import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES } from '../../ai-vault/scanners/antigravity/antigravity-history-prompt'
import { cohortAntigravityCandidatesByRoot } from '../../ai-vault/scanners/antigravity/antigravity-workspace-scan'
import { createAntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import { readAntigravityOpeningPrompt } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-parser'
import { createAntigravitySummaryWorkspaceLookup } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-summaries-lookup'
import type { SessionFileChoice } from '../../ai-vault/session-scanner-types'
import type { SessionSearchFileRow } from '../storage/session-search-store-types'
import { backfillAntigravitySessionCwds } from './session-search-antigravity-backfill-columns'
import { AntigravityWorkspaceSearchCache } from './session-search-antigravity-workspace-cache'
import {
  collectAdmittedAntigravityWindow,
  createAdmittedAntigravityPrefetchState
} from './session-search-antigravity-prefetch'

function makeSkewCandidates(
  root: string,
  historyPath: string,
  prefix: string,
  count: number,
  baseMtime: number
) {
  return Array.from({ length: count }, (_, i) => ({
    agent: 'antigravity' as const,
    file: {
      path: `${root}/brain/${prefix}-${String(i).padStart(5, '0')}/.system_generated/logs/transcript.jsonl`,
      mtimeMs: baseMtime + i,
      modifiedAt: '',
      sizeBytes: 10
    },
    codexHome: null,
    antigravityHistoryPath: historyPath
  }))
}

it('bounds summary cache, batches cohorted/interleaved/sparse roots, prunes stale siblings, and skips WAL-only prefix rereads', async () => {
  // Summary cache stays strictly bounded at 1,024 entries even on a single stable candidate Set.
  const stableHistory = '/stable/history.jsonl'
  const stableIds = new Set(Array.from({ length: 1_400 }, (_, i) => `id-${i}`))
  let batchReads = 0
  const lookup = createAntigravitySummaryWorkspaceLookup(
    async (_dbPath, ids) => {
      batchReads += 1
      return new Map(ids.map((id) => [id, `/repo/${id}`]))
    },
    new Map([[stableHistory, stableIds]])
  )
  const emptyResolved = { byId: new Map(), workspaceUriPathById: new Map() }
  for (const id of stableIds) {
    await lookup('/db', id, emptyResolved, stableHistory)
  }
  const readsAfterSweep = batchReads
  await lookup('/db', 'id-0', emptyResolved, stableHistory)
  expect(batchReads).toBe(readsAfterSweep + 1)

  // Interleaved roots preserve full 256-ID batching per root without discarding sibling windows.
  const interleaved = Array.from({ length: 600 }, (_, i) => ({
    agent: 'antigravity' as const,
    file: {
      path: `/interleaved-${i % 2}/brain/inter-${i}/.system_generated/logs/transcript.jsonl`,
      mtimeMs: 1_000 + i,
      modifiedAt: '',
      sizeBytes: 10
    },
    codexHome: null,
    antigravityHistoryPath: `/interleaved-${i % 2}/history.jsonl`
  }))
  const interState = createAdmittedAntigravityPrefetchState()
  const emptyStore = { retentionCutoff: null, indexedFile: () => null }
  let activeIdx = 0
  let interleavedQueries = 0
  const interleavedLookup = createAntigravitySummaryWorkspaceLookup(
    async (_dbPath, ids) => {
      interleavedQueries += 1
      return new Map(ids.map((id) => [id, `/repo/${id}`]))
    },
    (targetRoot) =>
      collectAdmittedAntigravityWindow(
        interleaved,
        new Map(),
        emptyStore,
        interState,
        activeIdx,
        undefined,
        targetRoot
      )
  )
  for (activeIdx = 0; activeIdx < interleaved.length; activeIdx++) {
    const entry = interleaved[activeIdx]!
    expect(
      await interleavedLookup(
        `/interleaved-${activeIdx % 2}/db`,
        `inter-${activeIdx}`,
        emptyResolved,
        entry.antigravityHistoryPath
      )
    ).toBe(`/repo/inter-${activeIdx}`)
  }
  expect(interleavedQueries).toBe(4)

  // Sparse multi-root prefetch scans the candidate list at most once across 30 roots.
  const sparseRoots = Array.from({ length: 30 }, (_, r) => `/sparse-${r}/history.jsonl`)
  const sparseCandidates = Array.from({ length: 300 }, (_, i) => ({
    agent: 'antigravity' as const,
    file: {
      path: `/sparse-${i % 30}/brain/sp-${i}/.system_generated/logs/transcript.jsonl`,
      mtimeMs: 1_000 + i,
      modifiedAt: '',
      sizeBytes: 10
    },
    codexHome: null,
    antigravityHistoryPath: sparseRoots[i % 30]!
  }))
  const sparseRows = new Map<string, SessionSearchFileRow>(
    sparseCandidates.map((c, i) => [
      c.file.path,
      {
        path: c.file.path,
        identity: null,
        mtimeMs: i < 30 ? 0 : c.file.mtimeMs,
        sizeBytes: 10,
        state: 'current',
        failCount: 0,
        failedMtimeMs: null,
        cwdMissing: false
      }
    ])
  )
  const sparseState = createAdmittedAntigravityPrefetchState()
  let indexedFileChecks = 0
  const sparseStore = {
    retentionCutoff: null,
    indexedFile: (path: string) => {
      indexedFileChecks += 1
      return { byteOffset: 10, mtimeMs: sparseRows.get(path)!.mtimeMs, sizeBytes: 10 }
    }
  }
  for (let r = 0; r < 30; r += 1) {
    const ids = collectAdmittedAntigravityWindow(
      sparseCandidates,
      sparseRows,
      sparseStore,
      sparseState,
      r,
      undefined,
      sparseRoots[r]
    ).get(sparseRoots[r]!)
    expect(ids ? [...ids] : []).toEqual([`sp-${r}`])
  }
  expect(indexedFileChecks).toBe(300)

  // Consumed sibling entries behind activeCandidateIndex are pruned so history-resolved siblings cannot cap batching.
  const skewCandidates = [
    ...makeSkewCandidates('/skew-a', '/skew-a/history.jsonl', 'a0', 1, 100),
    ...makeSkewCandidates('/skew-b', '/skew-b/history.jsonl', 'b', 1_025, 200),
    ...makeSkewCandidates('/skew-a', '/skew-a/history.jsonl', 'a', 300, 2_000)
  ]
  const skewState = createAdmittedAntigravityPrefetchState()
  collectAdmittedAntigravityWindow(
    skewCandidates,
    new Map(),
    emptyStore,
    skewState,
    0,
    undefined,
    '/skew-a/history.jsonl'
  )
  const afterB = collectAdmittedAntigravityWindow(
    skewCandidates,
    new Map(),
    emptyStore,
    skewState,
    1_026,
    undefined,
    '/skew-a/history.jsonl'
  ).get('/skew-a/history.jsonl')
  expect(afterB?.size).toBe(256)

  // Missing-target lookup stays bounded at 1,024 buffered sibling IDs instead of scanning/retaining all N.
  const absentTargetState = createAdmittedAntigravityPrefetchState()
  const absentCandidates = makeSkewCandidates('/only-b', '/only-b/history.jsonl', 'ob', 2_500, 100)
  collectAdmittedAntigravityWindow(
    absentCandidates,
    new Map(),
    emptyStore,
    absentTargetState,
    0,
    undefined,
    '/absent-a/history.jsonl'
  )
  expect(absentTargetState.bufferedCount).toBeLessThanOrEqual(1_024)
  expect(absentTargetState.scanIndex).toBeLessThanOrEqual(1_025)

  // Cohorting 30 interleaved roots under the 32 MiB cap builds 1 index/root and 1 IPC batch/root.
  const mixed: SessionFileChoice[] = Array.from({ length: 300 }, (_, i) => ({
    agent: 'antigravity',
    file: {
      path: `/coh-${i % 30}/brain/coh-${i}/.system_generated/logs/transcript.jsonl`,
      mtimeMs: 10_000 - i,
      modifiedAt: '',
      sizeBytes: 10
    },
    codexHome: null,
    antigravityHistoryPath: `/coh-${i % 30}/history.jsonl`
  }))
  const cohorted = cohortAntigravityCandidatesByRoot(mixed)
  const cohState = createAdmittedAntigravityPrefetchState()
  let cohIdx = 0
  let cohSummaryQueries = 0
  let cohMetadataReads = 0
  const cohLookup = createAntigravitySummaryWorkspaceLookup(
    async (_dbPath, ids) => {
      cohSummaryQueries += 1
      return new Map(ids.map((id) => [id, `/repo/${id}`]))
    },
    (targetRoot) =>
      collectAdmittedAntigravityWindow(
        cohorted,
        new Map(),
        emptyStore,
        cohState,
        cohIdx,
        undefined,
        targetRoot
      )
  )
  const cohResolver = createAntigravityWorkspaceResolver(
    async (p) => {
      if (p.endsWith('history.jsonl')) {
        cohMetadataReads += 1
      }
      return null
    },
    cohLookup,
    { maxRetainedIndexBytes: ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES }
  )
  for (cohIdx = 0; cohIdx < cohorted.length; cohIdx += 1) {
    const choice = cohorted[cohIdx]!
    const id = choice.file.path.split('/brain/')[1]!.split('/')[0]!
    const res = await cohResolver.enrich(
      { agent: 'antigravity', sessionId: id, filePath: choice.file.path, cwd: null },
      choice.antigravityHistoryPath!
    )
    expect(res.cwd).toBe(`/repo/${id}`)
  }
  expect(cohMetadataReads).toBe(30)
  expect(cohSummaryQueries).toBe(30)

  // WAL-only churn skips unchanged legacy opening-prompt reads; history.jsonl edits re-enable them.
  const tmpDir = await mkdtemp(join(tmpdir(), 'orca-ag-wal-perf-'))
  try {
    const legacyRoot = join(tmpDir, 'legacy-wal-root')
    const legacyHistory = join(legacyRoot, 'history.jsonl')
    const legacyWal = join(legacyRoot, 'conversation_summaries.db-wal')
    const legacyTxDir = join(legacyRoot, 'brain', 'leg-0', '.system_generated', 'logs')
    const legacyTx = join(legacyTxDir, 'transcript.jsonl')
    await mkdir(legacyTxDir, { recursive: true })
    await writeFile(
      legacyHistory,
      `${JSON.stringify({
        display: 'legacy only prompt',
        workspace: '/Users/ada/legacy-repo',
        timestamp: '2026-12-04T09:00:00.000Z'
      })}\n`
    )
    await writeFile(
      legacyTx,
      `${JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'unrelated prompt',
        created_at: '2026-12-04T09:00:00.000Z'
      })}\n`
    )
    const legacyCandidates: SessionFileChoice[] = [
      {
        agent: 'antigravity',
        file: { path: legacyTx, mtimeMs: 1_000, modifiedAt: '', sizeBytes: 10 },
        codexHome: null,
        antigravityHistoryPath: legacyHistory
      }
    ]
    const legacyRows = new Map<string, SessionSearchFileRow>([
      [
        legacyTx,
        {
          path: legacyTx,
          identity: null,
          mtimeMs: 1_000,
          sizeBytes: 10,
          state: 'current',
          failCount: 0,
          failedMtimeMs: null,
          cwdMissing: true,
          sessionRowId: 1
        }
      ]
    ])
    const legacyCache = new AntigravityWorkspaceSearchCache()
    let promptReads = 0
    const runLegacyBackfill = () =>
      backfillAntigravitySessionCwds({
        store: {
          retentionCutoff: null,
          acceptingReads: true,
          updateAntigravitySessions: async () => true
        },
        candidates: legacyCandidates,
        rows: legacyRows,
        readPaths: new Set(),
        retiredPaths: new Set(),
        createResolver: () =>
          createAntigravityWorkspaceResolver(
            async (p) =>
              p === legacyHistory
                ? JSON.stringify({
                    display: 'legacy only prompt',
                    workspace: '/Users/ada/legacy-repo',
                    timestamp: '2026-12-04T09:00:00.000Z'
                  })
                : null,
            undefined,
            {
              readOpeningPrompt: (fp, onError) => {
                promptReads += 1
                return readAntigravityOpeningPrompt(fp, undefined, onError)
              }
            }
          ),
        sawTransientFailure: () => false,
        sawSummaryFailure: () => false,
        full: true,
        cache: legacyCache
      })
    await runLegacyBackfill()
    expect(promptReads).toBe(1)
    await writeFile(legacyWal, 'wal-frame-1')
    await runLegacyBackfill()
    expect(promptReads).toBe(1)
    await writeFile(
      legacyHistory,
      `${JSON.stringify({
        display: 'legacy only prompt updated',
        workspace: '/Users/ada/legacy-repo',
        timestamp: '2026-12-04T09:00:00.000Z'
      })}\n`
    )
    await runLegacyBackfill()
    expect(promptReads).toBe(2)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
