import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import {
  discoverAntigravityDataRoots,
  discoverAntigravityUsageSources
} from './antigravity-data-discovery'
import { buildDeduplicatedAntigravityCandidates } from './antigravity-db-dedupe'
import {
  estimateAntigravityCostUsd,
  normalizeAntigravityModelForPricing,
  normalizeAntigravityModelName
} from './antigravity-model-pricing'
import { decodeProtoFields, protoTimestampMs } from './antigravity-protobuf'
import { scanAntigravityUsageFiles } from './scanner'
import {
  buildAntigravityUsageBreakdownRows,
  buildAntigravityUsageSummary
} from './snapshot-rollups'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-usage-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// Minimal protobuf encoder for building realistic synthetic Antigravity conversation DBs.
function encodeVarint(value: number): number[] {
  const out: number[] = []
  let remaining = BigInt(value)
  while (remaining >= 0x80n) {
    out.push(Number((remaining & 0x7fn) | 0x80n))
    remaining >>= 7n
  }
  out.push(Number(remaining))
  return out
}

function encodeVarintField(field: number, value: number): Uint8Array {
  return Uint8Array.from([...encodeVarint((field << 3) | 0), ...encodeVarint(value)])
}

function encodeBytesField(field: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([
    ...encodeVarint((field << 3) | 2),
    ...encodeVarint(payload.length),
    ...payload
  ])
}

function encodeStringField(field: number, text: string): Uint8Array {
  return encodeBytesField(field, new TextEncoder().encode(text))
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function buildUsageBlob(opts: {
  modelId: number
  uncachedInput: number
  output: number
  cacheWrite?: number
  cacheRead: number
  thinking?: number
  textOut?: number
  requestId?: string
}): Uint8Array {
  return concatBytes(
    encodeVarintField(1, opts.modelId),
    encodeVarintField(2, opts.uncachedInput),
    encodeVarintField(3, opts.output),
    ...(opts.cacheWrite ? [encodeVarintField(4, opts.cacheWrite)] : []),
    encodeVarintField(5, opts.cacheRead),
    ...(opts.requestId ? [encodeStringField(7, opts.requestId)] : []),
    ...(opts.thinking ? [encodeVarintField(9, opts.thinking)] : []),
    ...(opts.textOut ? [encodeVarintField(10, opts.textOut)] : []),
    ...(opts.requestId ? [encodeStringField(11, opts.requestId)] : [])
  )
}

function buildTimestampBlob(epochSeconds: number): Uint8Array {
  return encodeVarintField(1, epochSeconds)
}

describe('antigravity-model-pricing', () => {
  it('normalizes display labels and strips effort suffixes for pricing while leaving unpublished models unpriced', () => {
    expect(normalizeAntigravityModelName('Gemini 4 Neon (XHigh)')).toBe('gemini-4-neon-xhigh')
    expect(normalizeAntigravityModelName('Claude 4.6 Sonnet (High)')).toBe('claude-sonnet-4-6-high')

    expect(normalizeAntigravityModelForPricing('gemini-3.1-pro-high')).toBe('gemini-3.1-pro')
    expect(normalizeAntigravityModelForPricing('claude-opus-4-6-medium')).toBe('claude-opus-4-6')
    expect(normalizeAntigravityModelForPricing('gemini-4-neon-xhigh')).toBeNull()

    const cost = estimateAntigravityCostUsd('gemini-2.5-pro-high', {
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      cacheWriteInputTokens: 0,
      outputTokens: 100_000,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteInputTokens: 0,
      longContextOutputTokens: 0
    })
    // 500k uncached * $1.25 + 500k cached * $0.125 + 100k output * $10 = $1.6875
    expect(cost).toBeCloseTo(1.6875, 6)
    expect(
      estimateAntigravityCostUsd('gemini-4-neon-xhigh', {
        inputTokens: 10_000,
        cachedInputTokens: 5_000,
        cacheWriteInputTokens: 0,
        outputTokens: 1_000,
        longContextInputTokens: 0,
        longContextCachedInputTokens: 0,
        longContextCacheWriteInputTokens: 0,
        longContextOutputTokens: 0
      })
    ).toBeNull()
  })

  it('prices dated Claude IDs against their exact base model and includes Claude Opus 5.5 rates', () => {
    expect(normalizeAntigravityModelForPricing('claude-opus-4-5-20251101')).toBe('claude-opus-4-5')
    expect(normalizeAntigravityModelForPricing('claude-opus-4-5-20251101-high')).toBe(
      'claude-opus-4-5'
    )
    expect(normalizeAntigravityModelForPricing('claude-opus-4-20250514')).toBe('claude-opus-4')
    expect(normalizeAntigravityModelForPricing('claude-opus-4-9-20261201')).toBeNull()
    expect(normalizeAntigravityModelForPricing('claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(normalizeAntigravityModelForPricing('gemini-2.5-pro-preview-06-05')).toBe(
      'gemini-2.5-pro'
    )
    expect(normalizeAntigravityModelForPricing('gemini-2.5-flash-001')).toBe('gemini-2.5-flash')

    const opus45Cost = estimateAntigravityCostUsd('claude-opus-4-5-20251101', {
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteInputTokens: 0,
      longContextOutputTokens: 0
    })
    // Claude Opus 4.5 uncached input is $5/1M, NOT Claude Opus 4's $15/1M.
    expect(opus45Cost).toBeCloseTo(5, 6)

    const opus55Cost = estimateAntigravityCostUsd('claude-opus-5-5', {
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      cacheWriteInputTokens: 100_000,
      outputTokens: 1_000_000,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteInputTokens: 0,
      longContextOutputTokens: 0
    })
    // 500k uncached * $4 + 400k cache read * $0.2 + 100k cache write * $5 + 1M output * $20 = $22.58
    expect(opus55Cost).toBeCloseTo(22.58, 6)
  })
})

describe('antigravity-protobuf and dedupe edge cases', () => {
  it('returns null for protobuf timestamps outside the JS Date range', () => {
    const outOfRangeFields = decodeProtoFields(encodeVarintField(1, 8_640_000_000_001))
    expect(protoTimestampMs(outOfRangeFields)).toBeNull()

    const maxValidFields = decodeProtoFields(encodeVarintField(1, 8_640_000_000_000))
    expect(protoTimestampMs(maxValidFields)).toBe(8_640_000_000_000_000)
  })

  it('prefers a compatible generation concrete model over a step alias while keeping concrete step models', () => {
    const usage = decodeProtoFields(
      buildUsageBlob({
        modelId: 0,
        uncachedInput: 100,
        cacheRead: 200,
        output: 50,
        requestId: 'req-alias-1'
      })
    )
    const fallbackTs = Date.parse('2026-11-28T12:00:00Z')
    const candidates = buildDeduplicatedAntigravityCandidates(
      [
        {
          idx: 1,
          entry: { model: 'gemini-3.1-pro', modelId: 0, timestampMs: fallbackTs, usages: [] }
        },
        {
          idx: 2,
          entry: { model: 'gemini-3.1-pro', modelId: 0, timestampMs: fallbackTs, usages: [] }
        }
      ],
      [
        {
          idx: 1,
          entry: {
            model: 'gemini-3-flash-agent-a',
            modelId: 0,
            timestampMs: fallbackTs,
            usages: [usage]
          }
        },
        {
          idx: 2,
          entry: {
            model: 'claude-opus-4-6',
            modelId: 0,
            timestampMs: fallbackTs,
            usages: [
              decodeProtoFields(
                buildUsageBlob({
                  modelId: 0,
                  uncachedInput: 100,
                  cacheRead: 0,
                  output: 20,
                  requestId: 'req-concrete-2'
                })
              )
            ]
          }
        }
      ],
      fallbackTs,
      fallbackTs,
      new Map()
    )

    expect(candidates).toHaveLength(2)
    expect(candidates[0].model).toBe('gemini-3.1-pro')
    expect(candidates[0].modelQuality).toBe(4)
    expect(candidates[1].model).toBe('claude-opus-4-6')
    expect(candidates[1].modelQuality).toBe(4)
  })
})

describe('scanAntigravityUsageFiles', () => {
  it('deduplicates gen_metadata against steps, prefers DB over transcript, attributes subagents to parent worktrees, and falls back to transcript.jsonl', async () => {
    const root = makeTempDir()
    const worktreePath = join(root, 'repo-main')
    mkdirSync(worktreePath, { recursive: true })
    mkdirSync(join(root, 'conversations'), { recursive: true })

    // 1. Summary DB linking parent -> worktree and child -> parent.
    const summaryDb = new Database(join(root, 'conversation_summaries.db'))
    summaryDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        workspace_uris TEXT NOT NULL,
        parent_conversation_id TEXT NOT NULL DEFAULT ''
      );
    `)
    summaryDb
      .prepare(
        'INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id) VALUES (?, ?, ?)'
      )
      .run('conv-parent', JSON.stringify([pathToFileURL(worktreePath).href]), '')
    summaryDb
      .prepare(
        'INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id) VALUES (?, ?, ?)'
      )
      .run('conv-child', '[]', 'conv-parent')
    summaryDb.close()

    // 2. Parent conversation DB with matching gen_metadata + steps (same request ID -> must count once).
    const epochSeconds = Math.floor(Date.parse('2026-11-28T12:00:00Z') / 1000)
    const usageBlob = buildUsageBlob({
      modelId: 1036,
      uncachedInput: 2_000,
      cacheRead: 8_000,
      output: 700,
      thinking: 400,
      textOut: 300,
      requestId: 'req-parent-1'
    })
    const genInner = concatBytes(
      encodeVarintField(3, 1036),
      encodeBytesField(4, usageBlob),
      encodeBytesField(9, encodeBytesField(4, buildTimestampBlob(epochSeconds))),
      encodeStringField(19, 'gemini-3.1-pro'),
      encodeStringField(21, 'Gemini 3.1 Pro (High)')
    )
    const genRow = encodeBytesField(1, genInner)
    const stepRow = concatBytes(
      encodeBytesField(8, buildTimestampBlob(epochSeconds)),
      encodeBytesField(9, usageBlob),
      encodeBytesField(24, encodeVarintField(1, 1036))
    )

    const parentDb = new Database(join(root, 'conversations', 'conv-parent.db'))
    parentDb.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
    `)
    parentDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genRow)
    parentDb.prepare('INSERT INTO steps (idx, metadata) VALUES (?, ?)').run(2, stepRow)
    parentDb.close()

    // Duplicate plaintext transcript for conv-parent must NOT double-count once DB yielded usage.
    const parentTranscriptDir = join(root, 'brain', 'conv-parent', '.system_generated', 'logs')
    mkdirSync(parentTranscriptDir, { recursive: true })
    writeFileSync(
      join(parentTranscriptDir, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-28T12:00:00Z',
        model: 'gemini-3.1-pro-high',
        input_tokens: 2_000,
        cache_read_tokens: 8_000,
        output_tokens: 700
      })}\n`
    )

    // 3. Subagent conversation with ONLY transcript.jsonl -> inherits parent session & worktree.
    const childTranscriptDir = join(root, 'brain', 'conv-child', '.system_generated', 'logs')
    mkdirSync(childTranscriptDir, { recursive: true })
    writeFileSync(
      join(childTranscriptDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-28T12:05:00Z',
          model: 'gemini-4-neon-xhigh',
          input_tokens: 1_000,
          cache_read_tokens: 4_000,
          output_tokens: 500
        }),
        // Amended duplicate step_index must replace rather than sum.
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-28T12:05:01Z',
          model: 'gemini-4-neon-xhigh',
          input_tokens: 1_500,
          cache_read_tokens: 4_500,
          output_tokens: 600
        })
      ].join('\n')
    )

    const result = await scanAntigravityUsageFiles(
      [
        {
          repoId: 'repo-1',
          worktreeId: 'wt-1',
          path: worktreePath,
          displayName: 'Repo / main'
        }
      ],
      [],
      undefined,
      { overrideDataDirs: [root] }
    )

    // Both parent and child rolled into root session 'conv-parent' attributed to wt-1.
    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].sessionId).toBe('conv-parent')
    expect(result.sessions[0].primaryWorktreeId).toBe('wt-1')
    expect(result.sessions[0].eventCount).toBe(2)
    // Parent: 10,000 in (8,000 cached) + 700 out (400 reasoning); Child: 6,000 in (4,500 cached) + 600 out.
    expect(result.sessions[0].totalInputTokens).toBe(16_000)
    expect(result.sessions[0].totalCachedInputTokens).toBe(12_500)
    expect(result.sessions[0].totalOutputTokens).toBe(1_300)
    expect(result.sessions[0].totalReasoningOutputTokens).toBe(400)
    expect(result.sessions[0].totalTokens).toBe(17_300)

    const summary = buildAntigravityUsageSummary(
      'orca',
      'all',
      result.dailyAggregates,
      result.sessions
    )
    expect(summary.hasAnyAntigravityData).toBe(true)
    expect(summary.hasUnpricedModels).toBe(true)
    expect(summary.estimatedCostUsd).not.toBeNull()

    const byModel = buildAntigravityUsageBreakdownRows(
      'model',
      'orca',
      result.dailyAggregates,
      result.sessions
    )
    expect(byModel.map((row) => row.key)).toEqual(['gemini-3.1-pro-high', 'gemini-4-neon-xhigh'])
    expect(byModel[0].estimatedCostUsd).not.toBeNull()
    expect(byModel[1].estimatedCostUsd).toBeNull()

    const byProject = buildAntigravityUsageBreakdownRows(
      'project',
      'orca',
      result.dailyAggregates,
      result.sessions
    )
    expect(byProject).toHaveLength(1)
    expect(byProject[0].estimatedCostUsd).toBeCloseTo(byModel[0].estimatedCostUsd ?? 0, 8)

    // Second incremental scan reuses persisted entries with identical totals.
    const second = await scanAntigravityUsageFiles(
      [
        {
          repoId: 'repo-1',
          worktreeId: 'wt-1',
          path: worktreePath,
          displayName: 'Repo / main'
        }
      ],
      result.processedFiles,
      undefined,
      { overrideDataDirs: [root] }
    )
    expect(second.sessions[0].totalTokens).toBe(17_300)
  })

  it('counts each conversation once across live and backup roots and keeps live roots ahead of backup', async () => {
    const base = makeTempDir()
    const liveRoot = join(base, 'antigravity')
    const managedRoot = join(base, 'managed-acp')
    const backupRoot = join(base, 'antigravity-backup')
    mkdirSync(join(liveRoot, 'conversations'), { recursive: true })
    mkdirSync(join(managedRoot, 'conversations'), { recursive: true })
    mkdirSync(join(backupRoot, 'conversations'), { recursive: true })

    // Default discovery orders live and managed additional roots ahead of antigravity-backup,
    // regardless of whether unrelated home-directory roots like ~/.config/antigravity exist.
    const discoveredRoots = await discoverAntigravityDataRoots({
      environment: { GEMINI_HOME: base },
      additionalDataDirs: [managedRoot]
    })
    const normalizedRoots = discoveredRoots.map((entry) => entry.toLowerCase())
    const liveIdx = normalizedRoots.indexOf(realpathSync(liveRoot).toLowerCase())
    const managedIdx = normalizedRoots.indexOf(realpathSync(managedRoot).toLowerCase())
    const backupIdx = normalizedRoots.indexOf(realpathSync(backupRoot).toLowerCase())
    expect(liveIdx).toBeGreaterThanOrEqual(0)
    expect(managedIdx).toBeGreaterThanOrEqual(0)
    expect(backupIdx).toBeGreaterThan(liveIdx)
    expect(backupIdx).toBeGreaterThan(managedIdx)

    const epochSeconds = Math.floor(Date.parse('2026-11-28T14:00:00Z') / 1000)
    const writeConvDb = (dbPath: string, uncachedInput: number, requestId: string): void => {
      const usageBlob = buildUsageBlob({
        modelId: 1036,
        uncachedInput,
        cacheRead: 0,
        output: 500,
        requestId
      })
      const genRow = encodeBytesField(
        1,
        concatBytes(
          encodeVarintField(3, 1036),
          encodeBytesField(4, usageBlob),
          encodeBytesField(9, encodeBytesField(4, buildTimestampBlob(epochSeconds))),
          encodeStringField(19, 'gemini-3.1-pro')
        )
      )
      const db = new Database(dbPath)
      db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);')
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genRow)
      db.close()
    }

    // Shared DB exists in both live (3,500 total) and backup (1,500 total) -> live wins once.
    writeConvDb(join(liveRoot, 'conversations', 'conv-shared.db'), 3_000, 'req-shared')
    writeConvDb(join(backupRoot, 'conversations', 'conv-shared.db'), 1_000, 'req-shared-old')
    // Backup-only DB (2,500 total) -> still counted.
    writeConvDb(join(backupRoot, 'conversations', 'conv-backup-only.db'), 2_000, 'req-backup')

    // Transcript-only conversation duplicated across live (900 total) and backup (400 total) -> live wins once.
    for (const [rootDir, inputTokens] of [
      [liveRoot, 800],
      [backupRoot, 300]
    ] as const) {
      const logDir = join(rootDir, 'brain', 'conv-transcript-dup', '.system_generated', 'logs')
      mkdirSync(logDir, { recursive: true })
      writeFileSync(
        join(logDir, 'transcript.jsonl'),
        `${JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-28T14:05:00Z',
          model: 'gemini-3.1-pro',
          input_tokens: inputTokens,
          cache_read_tokens: 0,
          output_tokens: 100
        })}\n`
      )
    }

    const first = await scanAntigravityUsageFiles([], [], undefined, {
      overrideDataDirs: [liveRoot, backupRoot]
    })
    const totalsBySession = new Map(first.sessions.map((s) => [s.sessionId, s.totalTokens]))
    expect(totalsBySession.get('conv-shared')).toBe(3_500)
    expect(totalsBySession.get('conv-backup-only')).toBe(2_500)
    expect(totalsBySession.get('conv-transcript-dup')).toBe(900)
    expect(first.sessions).toHaveLength(3)

    // Incremental scan preserves exact single-counting across roots.
    const second = await scanAntigravityUsageFiles([], first.processedFiles, undefined, {
      overrideDataDirs: [liveRoot, backupRoot]
    })
    expect(second.sessions).toHaveLength(3)
    expect(second.sessions.reduce((sum, s) => sum + s.totalTokens, 0)).toBe(6_900)
  })

  it('retains the previous DB projection on transient read failure without falling back to transcript or losing retries', async () => {
    const root = makeTempDir()
    const dbPath = join(root, 'conversations', 'conv-flaky.db')
    mkdirSync(join(root, 'conversations'), { recursive: true })

    const epochSeconds = Math.floor(Date.parse('2026-11-28T15:00:00Z') / 1000)
    const writeDb = (uncachedInput: number): void => {
      const usageBlob = buildUsageBlob({
        modelId: 1036,
        uncachedInput,
        cacheRead: 1_000,
        output: 200,
        thinking: 100,
        textOut: 100,
        requestId: `req-flaky-${uncachedInput}`
      })
      const genRow = encodeBytesField(
        1,
        concatBytes(
          encodeVarintField(3, 1036),
          encodeBytesField(4, usageBlob),
          encodeBytesField(9, encodeBytesField(4, buildTimestampBlob(epochSeconds))),
          encodeStringField(19, 'gemini-3.1-pro')
        )
      )
      const db = new Database(dbPath)
      db.exec(
        'DROP TABLE IF EXISTS gen_metadata; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);'
      )
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genRow)
      db.close()
    }

    writeDb(2_000)

    // Transcript with different token count should remain suppressed while DB projection is retained.
    const transcriptDir = join(root, 'brain', 'conv-flaky', '.system_generated', 'logs')
    mkdirSync(transcriptDir, { recursive: true })
    writeFileSync(
      join(transcriptDir, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-28T15:00:00Z',
        model: 'gemini-3.1-pro',
        input_tokens: 9_999,
        cache_read_tokens: 0,
        output_tokens: 1
      })}\n`
    )

    const initial = await scanAntigravityUsageFiles([], [], undefined, { overrideDataDirs: [root] })
    expect(initial.sessions).toHaveLength(1)
    expect(initial.sessions[0].totalTokens).toBe(3_200)
    expect(initial.sessions[0].totalReasoningOutputTokens).toBe(100)

    // Corrupt DB temporarily so reading throws while file fingerprint changes.
    writeFileSync(dbPath, 'not-a-valid-sqlite-file')
    const duringFailure = await scanAntigravityUsageFiles([], initial.processedFiles, undefined, {
      overrideDataDirs: [root]
    })
    expect(duringFailure.sessions).toHaveLength(1)
    expect(duringFailure.sessions[0].totalTokens).toBe(3_200)
    expect(duringFailure.sessions[0].totalReasoningOutputTokens).toBe(100)

    // Restoring a readable DB with updated usage is retried and picked up on the next scan.
    rmSync(dbPath, { force: true })
    writeDb(4_000)
    const recovered = await scanAntigravityUsageFiles([], duringFailure.processedFiles, undefined, {
      overrideDataDirs: [root]
    })
    expect(recovered.sessions).toHaveLength(1)
    expect(recovered.sessions[0].totalTokens).toBe(5_200)
  })

  it('ignores discovered files whose canonical path escapes the selected data root', async () => {
    const base = makeTempDir()
    const root = join(base, 'root')
    const outside = join(base, 'outside')
    mkdirSync(root, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'escaped.db'), 'dummy')

    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(outside, join(root, 'conversations'), linkType)

    const sources = await discoverAntigravityUsageSources([root])
    expect(sources).toEqual([])
  })
})
