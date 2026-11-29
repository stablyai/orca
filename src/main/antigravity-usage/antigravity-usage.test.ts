import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import {
  estimateAntigravityCostUsd,
  normalizeAntigravityModelForPricing,
  normalizeAntigravityModelName
} from './antigravity-model-pricing'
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
})
