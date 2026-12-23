import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  antigravityHistoryPromptHash,
  findAntigravityPromptBucketWorkspace,
  indexAntigravityHistory
} from '../../ai-vault/scanners/antigravity/antigravity-history-prompt'
import { cohortAntigravityCandidatesByRoot } from '../../ai-vault/scanners/antigravity/antigravity-workspace-scan'
import { createAntigravityWorkspaceResolver } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-history'
import { readAntigravityOpeningPrompt } from '../../ai-vault/scanners/antigravity/session-scanner-antigravity-parser'
import type { SessionFileChoice } from '../../ai-vault/session-scanner-types'
import type { SessionSearchFileRow } from '../storage/session-search-store-types'
import { backfillAntigravitySessionCwds } from './session-search-antigravity-backfill-columns'
import { AntigravityWorkspaceSearchCache } from './session-search-antigravity-workspace-cache'

it('binary-searches prompt buckets, caps opening-prompt reads at 256 KiB, cohorts roots, and scopes prompt fallback to backfill', async () => {
  // Binary-searched prompt bucket handles 10k duplicate-prompt entries and preserves ±2s ambiguity.
  const commonHash = antigravityHistoryPromptHash('continue')!
  const bucket = Array.from({ length: 10_000 }, (_, i) => ({
    timestampMs: 1_700_000_000_000 + i * 10_000,
    workspace: `/Users/ada/repo-${i}`
  }))
  bucket.splice(5_001, 0, {
    timestampMs: 1_700_000_000_000 + 5_000 * 10_000 + 500,
    workspace: '/Users/ada/ambiguous-twin'
  })
  const byPrompt = new Map([[commonHash, bucket]])
  expect(
    findAntigravityPromptBucketWorkspace(
      {
        hash: commonHash,
        timestamp: new Date(1_700_000_000_000 + 4_200 * 10_000 + 800).toISOString()
      },
      byPrompt
    )
  ).toBe('/Users/ada/repo-4200')
  expect(
    findAntigravityPromptBucketWorkspace(
      {
        hash: commonHash,
        timestamp: new Date(1_700_000_000_000 + 5_000 * 10_000 + 200).toISOString()
      },
      byPrompt
    )
  ).toBeNull()
  expect(
    findAntigravityPromptBucketWorkspace(
      {
        hash: commonHash,
        timestamp: new Date(1_700_000_000_000 + 4_200 * 10_000 + 4_000).toISOString()
      },
      byPrompt
    )
  ).toBeNull()

  // Cohorting interleaved roots preserves non-Antigravity slots and groups Antigravity roots contiguously.
  const mixed: SessionFileChoice[] = [
    {
      agent: 'claude',
      file: { path: '/claude/0.jsonl', mtimeMs: 1_000, modifiedAt: '', sizeBytes: 10 },
      codexHome: null
    },
    {
      agent: 'antigravity',
      file: {
        path: '/r0/brain/a/.system_generated/logs/transcript.jsonl',
        mtimeMs: 900,
        modifiedAt: '',
        sizeBytes: 10
      },
      codexHome: null,
      antigravityHistoryPath: '/r0/history.jsonl'
    },
    {
      agent: 'antigravity',
      file: {
        path: '/r1/brain/b/.system_generated/logs/transcript.jsonl',
        mtimeMs: 800,
        modifiedAt: '',
        sizeBytes: 10
      },
      codexHome: null,
      antigravityHistoryPath: '/r1/history.jsonl'
    },
    {
      agent: 'claude',
      file: { path: '/claude/1.jsonl', mtimeMs: 700, modifiedAt: '', sizeBytes: 10 },
      codexHome: null
    },
    {
      agent: 'antigravity',
      file: {
        path: '/r0/brain/c/.system_generated/logs/transcript.jsonl',
        mtimeMs: 600,
        modifiedAt: '',
        sizeBytes: 10
      },
      codexHome: null,
      antigravityHistoryPath: '/r0/history.jsonl'
    }
  ]
  const cohorted = cohortAntigravityCandidatesByRoot(mixed)
  expect(cohorted.map((c) => c.file.path)).toEqual([
    '/claude/0.jsonl',
    '/r0/brain/a/.system_generated/logs/transcript.jsonl',
    '/r0/brain/c/.system_generated/logs/transcript.jsonl',
    '/claude/1.jsonl',
    '/r1/brain/b/.system_generated/logs/transcript.jsonl'
  ])

  const tmpDir = await mkdtemp(join(tmpdir(), 'orca-ag-opening-prompt-'))
  const legacyTx = join(
    tmpDir,
    'legacy-root',
    'brain',
    'leg-0',
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
  try {
    // readAntigravityOpeningPrompt caps reads at 256 KiB instead of scanning oversized leading records.
    const oversizedPath = join(tmpDir, 'oversized.jsonl')
    const oversizedLine = JSON.stringify({
      source: 'SYSTEM',
      type: 'CONTEXT',
      content: 'x'.repeat(300 * 1024)
    })
    const trailingPrompt = JSON.stringify({
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: 'hello after 300kb',
      created_at: '2026-12-04T09:00:00.000Z'
    })
    await writeFile(oversizedPath, `${oversizedLine}\n${trailingPrompt}\n`)
    expect(await readAntigravityOpeningPrompt(oversizedPath)).toBeUndefined()

    const normalPath = join(tmpDir, 'normal.jsonl')
    await writeFile(
      normalPath,
      `${JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'café 🚀 prompt',
        created_at: '2026-12-04T09:05:00.000Z'
      })}\n`
    )
    expect(await readAntigravityOpeningPrompt(normalPath)).toEqual({
      hash: antigravityHistoryPromptHash('café 🚀 prompt'),
      timestamp: '2026-12-04T09:05:00.000Z'
    })

    // Already-parsed sessions without allowOpeningPromptRead never trigger opening-prompt reads.
    // ID-bearing history.jsonl rows stay out of byPrompt so another session cannot steal their workspace.
    const idOnlyHistory = indexAntigravityHistory(
      JSON.stringify({
        conversationId: 'conv-a',
        display: 'continue',
        workspace: '/Users/ada/repo-a',
        timestamp: '2026-12-04T09:05:00.000Z'
      })
    )
    expect(idOnlyHistory.byId.get('conv-a')).toBe('/Users/ada/repo-a')
    expect(idOnlyHistory.byPrompt.size).toBe(0)

    // ACP sessions without a .meta cwd fall through to summary DB lookup.
    const acpSummaryResolver = createAntigravityWorkspaceResolver(
      async () => null,
      async (_dbPath, sessionId) => (sessionId === 'acp-no-meta' ? '/Users/ada/acp-summary' : null)
    )
    expect(
      (
        await acpSummaryResolver.enrich(
          {
            agent: 'antigravity',
            sessionId: 'acp-no-meta',
            filePath:
              '/state/antigravity-acp/brain/acp-no-meta/.system_generated/logs/transcript.jsonl',
            cwd: null
          },
          '/state/antigravity-acp/history.jsonl'
        )
      ).cwd
    ).toBe('/Users/ada/acp-summary')
    const legacyRoot = join(tmpDir, 'legacy-root')
    const legacyHistory = join(legacyRoot, 'history.jsonl')
    await mkdir(join(legacyRoot, 'brain', 'leg-0', '.system_generated', 'logs'), {
      recursive: true
    })
    const legacyHistoryLine = JSON.stringify({
      display: 'café 🚀 prompt',
      workspace: '/Users/ada/legacy-repo',
      timestamp: '2026-12-04T09:05:00.000Z'
    })
    await writeFile(legacyHistory, `${legacyHistoryLine}\n`)
    await writeFile(
      legacyTx,
      `${JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'café 🚀 prompt',
        created_at: '2026-12-04T09:05:00.000Z'
      })}\n`
    )
    const parsedSessionResolver = createAntigravityWorkspaceResolver(
      async (p) => (p === legacyHistory ? legacyHistoryLine : null),
      undefined,
      {
        readOpeningPrompt: async () => {
          throw new Error('parsed sessions must not invoke opening-prompt fallback')
        }
      }
    )
    expect(
      (
        await parsedSessionResolver.enrich(
          { agent: 'antigravity', sessionId: 'leg-0', filePath: legacyTx, cwd: null },
          legacyHistory
        )
      ).cwd
    ).toBeNull()

    // Temporary EACCES on legacy opening-prompt read keeps backfill retryable until permissions recover.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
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
      const resolved: (readonly [string, string])[] = []
      let metaFailed = false
      const runLegacyBackfill = () => {
        metaFailed = false
        return backfillAntigravitySessionCwds({
          store: {
            retentionCutoff: null,
            acceptingReads: true,
            updateAntigravitySessions: async ({ values: batch }) => {
              resolved.push(...batch)
              return true
            }
          },
          candidates: legacyCandidates,
          rows: legacyRows,
          readPaths: new Set(),
          retiredPaths: new Set(),
          createResolver: () =>
            createAntigravityWorkspaceResolver(
              async (p) => (p === legacyHistory ? legacyHistoryLine : null),
              undefined,
              {
                onMetadataReadFailure: () => {
                  metaFailed = true
                },
                readOpeningPrompt: (fp, onError) =>
                  readAntigravityOpeningPrompt(fp, undefined, onError)
              }
            ),
          sawTransientFailure: () => metaFailed,
          sawSummaryFailure: () => false,
          full: true,
          cache: legacyCache
        })
      }
      await chmod(legacyTx, 0)
      await runLegacyBackfill()
      expect(metaFailed).toBe(true)
      expect(resolved).toEqual([])
      expect(legacyCache.getBackfill(legacyHistory)?.fullComplete).toBe(false)
      await chmod(legacyTx, 0o600)
      await runLegacyBackfill()
      expect(resolved).toEqual([[legacyTx, '/Users/ada/legacy-repo']])
    }
  } finally {
    await chmod(legacyTx, 0o600).catch(() => {})
    await rm(tmpDir, { recursive: true, force: true })
  }
})
