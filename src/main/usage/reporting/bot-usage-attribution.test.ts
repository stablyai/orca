import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readClaudeUsageScanFile } from '../../claude-usage/transcript-record-parser'
import { projectClaudeUsageScanFile } from '../../claude-usage/transcript-usage-projection'
import { serializeClaudeUsageReport } from '../../claude-usage/persisted-usage-report'
import { codexUsageAggregation } from '../../codex-usage/codex-usage-aggregation'
import { ClaudeUsageStore } from '../../claude-usage/store'
import { CodexUsageStore } from '../../codex-usage/store'
import { CODEX_USAGE_SCHEMA_VERSION } from '../../codex-usage/codex-usage-provider'
import type { UsageStoreHost } from '../usage-store-host'
import { queryBotUsage } from './bot-usage-query'
import { BotUsageQuery } from '#shared/agent-usage/analytics/bot-usage'
import { SessionDailyBuilder } from './session-daily-builder'
import { sealSessionDailyProjection } from './session-daily-projection'
import { mergeClaudeDailyAggregates } from '../../claude-usage/usage-aggregation'
import { getUsageTimeZoneKey } from './range-query/usage-calendar-range'
import type { ClaudeUsageDailyAggregate } from '../../claude-usage/types'

it('keeps session/day ownership through amended Claude records, persistence and read-only queries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-bot-usage-'))
  const transcript = join(directory, 'sanitized.jsonl')
  const row = (sessionId: string, day: number, output: number) =>
    `${JSON.stringify({
      type: 'assistant',
      sessionId,
      timestamp: new Date(2026, 11, day, 12).toISOString(),
      cwd: directory,
      requestId: `${sessionId}-${day}`,
      message: {
        id: `${sessionId}-${day}`,
        model: 'claude-sonnet-4-6',
        usage: {
          input_tokens: 100,
          output_tokens: output,
          cache_read_input_tokens: 50,
          cache_creation_input_tokens: 20
        }
      }
    })}\n`
  const reportPath = join(directory, 'orca-claude-usage.json')
  let store: ClaudeUsageStore | undefined
  try {
    await writeFile(transcript, row('chat', 7, 10) + row('worker', 7, 5) + row('chat', 8, 30))
    const first = await projectClaudeUsageScanFile(
      await readClaudeUsageScanFile(transcript),
      new Map(),
      getUsageTimeZoneKey(),
      () => true
    )
    await writeFile(
      transcript,
      row('chat', 7, 10) + row('worker', 7, 5) + row('chat', 8, 30) + row('chat', 7, 15)
    )
    const amended = await projectClaudeUsageScanFile(
      await readClaudeUsageScanFile(transcript, first.parseResumeState),
      new Map(),
      getUsageTimeZoneKey(),
      () => true,
      first
    )
    const serialized = serializeClaudeUsageReport({
      schemaVersion: 7,
      worktreeFingerprint: '[]',
      processedFiles: [amended],
      sessions: amended.sessions,
      ...(() => {
        const coarse = new Map<string, ClaudeUsageDailyAggregate>()
        mergeClaudeDailyAggregates(coarse, amended.dailyAggregates, false)
        const dailyAggregates = [...coarse.values()]
        const builder = new SessionDailyBuilder('claude')
        for (const row of amended.dailyAggregates) {
          builder.add(row)
        }
        return {
          dailyAggregates,
          sessionDaily: sealSessionDailyProjection(
            builder.finish(amended.sessions, dailyAggregates),
            { lastScanCompletedAt: 2 }
          )
        }
      })(),
      scanState: {
        enabled: true,
        lastScanStartedAt: 1,
        lastScanCompletedAt: 2,
        lastScanError: null
      }
    })
    await writeFile(reportPath, serialized)
    store = new ClaudeUsageStore(usageStoreHost(directory))
    const query = BotUsageQuery.parse({
      from: '2026-12-07',
      to: '2026-12-07',
      claims: [
        { sessionId: 'chat', entityId: 'home', chatId: 'home', kind: 'chat' },
        { sessionId: 'chat', entityId: 'home', chatId: 'home', kind: 'chat' },
        { sessionId: 'worker', entityId: 'worker', chatId: 'home', kind: 'worker' }
      ]
    })
    const usage = await store.getBotUsage(query)
    expect(usage.total).toMatchObject({
      inputTokens: 200,
      cacheReadTokens: 100,
      cacheWriteTokens: 40,
      outputTokens: 20,
      reasoningOutputTokens: null,
      totalTokens: 360,
      rows: 2,
      unpricedRows: 0
    })
    expect(usage.entities.map((entity) => entity.usage?.outputTokens)).toEqual([15, 5])
    expect(usage.unmatchedHostUsage).toEqual({
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: null,
      totalTokens: 0,
      estimatedCostUsd: 0,
      pricedSubtotalUsd: 0,
      unpricedRows: 0,
      inferredPricing: false,
      inferredPricingRows: 0,
      rows: 0
    })
    const conflict = await store.getBotUsage({ ...query, excludedSessionIds: ['worker'] })
    expect(conflict.total?.totalTokens).toBe(185)
    expect(conflict.unmatchedHostUsage?.totalTokens).toBe(175)
    expect(conflict.excludedSessions).toBe(1)
    expect(await readFile(reportPath, 'utf8')).toBe(serialized)
  } finally {
    await store?.flush()
    await rm(directory, { recursive: true, force: true })
  }
})

it('counts Codex cache and reasoning once, retaining unpriced and legacy usage outside bot totals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-bot-codex-usage-'))
  let store: CodexUsageStore | undefined
  try {
    const event = {
      sessionId: 'codex-chat',
      rootSessionId: null,
      timestamp: '2026-12-07T12:00:00Z',
      eventKey: 'one',
      model: 'unknown-model',
      cwd: null,
      day: '2026-12-07',
      projectKey: 'folder',
      projectLabel: 'folder',
      repoId: null,
      worktreeId: null,
      inputTokens: 100,
      cachedInputTokens: 60,
      cacheWriteTokens: 10,
      outputTokens: 20,
      reasoningOutputTokens: 8,
      totalTokens: 120,
      hasInferredPricing: false,
      longContextInputTokens: 0,
      longContextCachedInputTokens: 0,
      longContextCacheWriteTokens: 0,
      longContextOutputTokens: 0
    }
    const rollup = codexUsageAggregation.aggregate([
      event,
      { ...event, sessionId: 'unlinked', eventKey: 'two' }
    ])
    const legacy = { ...rollup.dailyAggregates[0], sessionId: undefined }
    const sourceRows = [...rollup.dailyAggregates, legacy]
    const coarse = new Map()
    codexUsageAggregation.mergeDailyAggregates(coarse, sourceRows, false)
    const dailyAggregates = [...coarse.values()]
    const builder = new SessionDailyBuilder('codex')
    for (const row of sourceRows) {
      builder.add(row)
    }
    await writeFile(
      join(directory, 'orca-codex-usage.json'),
      JSON.stringify({
        schemaVersion: CODEX_USAGE_SCHEMA_VERSION,
        worktreeFingerprint: '[]',
        processedFiles: [],
        ...rollup,
        dailyAggregates,
        sessionDaily: sealSessionDailyProjection(builder.finish(rollup.sessions, dailyAggregates), {
          lastScanCompletedAt: 2
        }),
        // A scan failed after the good one.
        scanState: {
          enabled: false,
          lastScanStartedAt: 3,
          lastScanCompletedAt: 2,
          lastScanError: 'scan failed'
        }
      })
    )
    store = new CodexUsageStore(usageStoreHost(directory))
    const query = BotUsageQuery.parse({
      from: '2026-12-07',
      to: '2026-12-07',
      claims: [{ sessionId: 'codex-chat', entityId: 'chat', chatId: 'chat', kind: 'chat' }]
    })
    const result = await store.getBotUsage(query)
    expect(result.total).toMatchObject({
      inputTokens: 30,
      cacheReadTokens: 60,
      cacheWriteTokens: 10,
      outputTokens: 20,
      reasoningOutputTokens: 8,
      totalTokens: 120,
      estimatedCostUsd: null,
      pricedSubtotalUsd: null,
      unpricedRows: 1
    })
    expect(result.unmatchedHostUsage?.totalTokens).toBe(240)
    expect(result.legacyRows).toBe(1)
    expect(result.scanState.enabled).toBe(false)
    const ambiguous = await store.getBotUsage({
      ...query,
      claims: [...query.claims, { ...query.claims[0], entityId: 'different-bot' }]
    })
    expect(ambiguous.total).toBeNull()
    expect(ambiguous.unmatchedHostUsage?.totalTokens).toBe(360)
    const outside = await store.getBotUsage({ ...query, from: '2026-12-08', to: '2026-12-08' })
    expect(outside.entities).toEqual([])
    expect(outside.outsideRangeEntities).toBe(1)
    expect(outside.total).toBeNull()
    expect(outside.unmatchedHostUsage).toBeNull()
    const fullyAttributed = queryBotUsage('codex', rollup.dailyAggregates, result.scanState, {
      ...query,
      claims: [
        ...query.claims,
        { sessionId: 'unlinked', entityId: 'other', chatId: 'other', kind: 'chat' }
      ]
    })
    expect(fullyAttributed.unmatchedHostUsage).toMatchObject({
      totalTokens: 0,
      reasoningOutputTokens: 0,
      estimatedCostUsd: 0,
      pricedSubtotalUsd: 0,
      unpricedRows: 0,
      rows: 0
    })
  } finally {
    await store?.flush()
    await rm(directory, { recursive: true, force: true })
  }
})

it('leaves a legacy inline cache unmigrated when only a bot query reads it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-bot-legacy-usage-'))
  try {
    const name = 'orca-codex-usage.json'
    const legacy = JSON.stringify({
      schemaVersion: 8,
      worktreeFingerprint: '[]',
      processedFiles: [{ path: 'rollout.jsonl' }],
      sessions: [],
      dailyAggregates: [],
      scanState: {
        enabled: true,
        lastScanStartedAt: 1,
        lastScanCompletedAt: 2,
        lastScanError: null
      }
    })
    await writeFile(join(directory, name), legacy)
    const store = new CodexUsageStore(usageStoreHost(directory))
    const query = BotUsageQuery.parse({ from: '2026-12-07', to: '2026-12-07', claims: [] })
    expect((await store.getBotUsage(query)).scanState.enabled).toBe(true)
    await store.flush()
    expect(await readdir(directory)).toEqual([name])
    expect(await readFile(join(directory, name), 'utf8')).toBe(legacy)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

function usageStoreHost(userDataPath: string): UsageStoreHost {
  return {
    userDataPath,
    signal: new AbortController().signal,
    readCatalog: async () => ({ repoIds: [], worktreesByRepo: [] }),
    claudeProfileDirs: async () => [],
    openCodeAccountDataDirs: async () => [],
    telemetry: { isEnabled: async () => false, capture: async () => true }
  }
}
