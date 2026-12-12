import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { VibeLiveUsage } from './live-usage'
import { appendVibeLedgerBatch } from './ledger-append'
import { scanMistralVibeUsage } from './scanner'
import {
  buildMistralVibeUsageSummary,
  buildMistralVibeUsageRecentSessions,
  buildMistralVibeUsageBreakdownRows
} from './snapshot-rollups'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vibe-local-pricing-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('prices reconciled usage with its own home, scope, model and current rates across incremental scans', async () => {
  const home = join(root, 'account-a'),
    other = join(root, 'account-b'),
    project = join(root, 'project')
  await Promise.all([home, other, project].map((path) => mkdir(path)))
  await writeFile(
    join(home, 'config.toml'),
    '[models.shared]\nname="hosted"\ninput_price=2\noutput_price=4\ncached_input_price=0\n[models.free]\ninput_price=0\noutput_price=0\n[models.unknown]\nname="shared"\n'
  )
  await writeFile(
    join(other, 'config.toml'),
    '[[models]]\nalias="shared"\nname="hosted"\ninput_price=10\noutput_price=20\n[[models]]\nalias="partial"\noutput_price=5\n'
  )
  const writer = (path: string) =>
    new VibeLiveUsage(
      path,
      (error) => {
        throw error
      },
      appendVibeLedgerBatch,
      () => root
    )
  const a = writer(home),
    b = writer(other)
  const at = new Date(2026, 1, 1, 10).getTime()
  const record = (
    usage: VibeLiveUsage,
    sessionId: string,
    turnId: string,
    model: string,
    cwd: string,
    inputTokens: number,
    outputTokens: number,
    cachedInputTokens: number,
    time = at
  ) =>
    usage.record({
      sessionId,
      turnId,
      model,
      cwd,
      at: time,
      counts: { inputTokens, outputTokens, cachedInputTokens }
    })
  record(a, 'mixed', 't1', 'shared', project, 1e6, 1e6, 5e5)
  record(a, 'free', 't', 'free', project, 1e6, 0, 0)
  record(b, 'priced', 't', 'shared', other, 1e6, 1e6, 5e5)
  record(b, 'partial', 't', 'partial', other, 1e6, 1e6, 0)
  await Promise.all([a.drain(), b.drain()])
  const worktrees = [{ repoId: 'repo', worktreeId: 'wt', displayName: 'Tracked', path: project }]
  const scan = (previous?: Awaited<ReturnType<typeof scanMistralVibeUsage>>) =>
    scanMistralVibeUsage(worktrees, [home, other], undefined, previous?.processedFiles, root)
  const first = await scan()
  const warm = await scan(first)
  expect(warm.ledgerChanged).toBe(false)
  expect(first.sessions.find((row) => row.sessionId === 'free')).toMatchObject({
    estimatedCostUsd: 0,
    unpricedTokens: 0
  })
  record(a, 'mixed', 't2', 'unconfigured', other, 2e6, 1e6, 5e5, at + 86400000)
  await a.drain()
  const next = await scan(warm)
  expect(next.processedFiles.find((row) => row.id === 'mixed')?.cursor?.rowid).toBeGreaterThan(0)
  const summary = (scope: 'all' | 'orca') =>
    buildMistralVibeUsageSummary(
      scope,
      'all',
      filterUsageDaily(next.dailyAggregates, scope, 'all'),
      filterUsageSessions(next.sessions, scope, 'all')
    )
  expect(summary('all')).toMatchObject({
    estimatedCostUsd: 40,
    unpricedTokens: 2e6,
    totalTokens: 8e6
  })
  expect(summary('orca')).toMatchObject({
    estimatedCostUsd: 5,
    unpricedTokens: 0,
    totalTokens: 3e6
  })
  expect(
    buildMistralVibeUsageBreakdownRows('model', 'all', next.dailyAggregates, next.sessions).find(
      (row) => row.key === 'shared'
    )
  ).toMatchObject({ estimatedCostUsd: 35, unpricedTokens: 0 })
  expect(
    buildMistralVibeUsageRecentSessions(next.sessions, 'orca').find(
      (row) => row.sessionId === 'mixed'
    )
  ).toMatchObject({
    model: 'shared',
    projectLabel: 'Tracked',
    estimatedCostUsd: 5,
    unpricedTokens: 0,
    totalTokens: 2e6
  })
  await writeFile(
    join(home, 'config.toml'),
    '[models.shared]\ninput_price=4\noutput_price=0\ncached_input_price=0\n'
  )
  const repriced = await scan(next)
  expect(repriced.sessions.find((row) => row.sessionId === 'mixed')).toMatchObject({
    estimatedCostUsd: 2,
    unpricedTokens: 1e6
  })
  expect(repriced.sessions.find((row) => row.sessionId === 'priced')).toMatchObject({
    estimatedCostUsd: 30,
    unpricedTokens: 0
  })
  expect(repriced.sessions.find((row) => row.sessionId === 'free')).toMatchObject({
    estimatedCostUsd: 0,
    unpricedTokens: 1e6
  })
  expect((await scan(repriced)).ledgerChanged).toBe(false)
  const free = buildMistralVibeUsageBreakdownRows(
    'model',
    'all',
    repriced.dailyAggregates,
    repriced.sessions
  ).find((row) => row.key === 'free')
  expect(free).toMatchObject({ estimatedCostUsd: null, unpricedTokens: 1e6 })
  expect(
    buildMistralVibeUsageBreakdownRows('project', 'all', next.dailyAggregates, next.sessions).find(
      (row) => row.label === 'Tracked'
    )
  ).toMatchObject({ totalTokens: 3e6, estimatedCostUsd: 5, unpricedTokens: 0 })

  // A copied observation with different home rates has no single supported price.
  record(a, 'copied', 't', 'shared', project, 1e6, 0, 0)
  record(b, 'copied', 't', 'shared', project, 1e6, 0, 0)
  await Promise.all([a.drain(), b.drain()])
  const merged = await scan(repriced)
  expect(merged.sessions.find((row) => row.sessionId === 'copied')).toMatchObject({
    totalTokens: 1e6,
    unpricedTokens: 1e6,
    eventCount: 1
  })
})

it('admits a matching Vibe 2.x catalogue and excludes stale, orphaned and linked usage metadata', async () => {
  const home = join(root, 'account'),
    dir = join(home, 'logs', 'session', 'unified', 's'),
    journal = join(dir, 'journal', '0000000000000001.jsonl')
  await mkdir(dirname(journal), { recursive: true })
  const bytes = JSON.stringify({
    store_format: 'mistral.vibe.unified-session-store/v1',
    session_id: 's',
    generation: '0000000000000001',
    snapshot_sequence: 0
  })
  await writeFile(join(dir, 'CURRENT'), bytes)
  await writeFile(journal, '{}\n')
  const { size, mtimeNs } = await stat(journal, { bigint: true })
  const key = {
    current_sha256: createHash('sha256').update(bytes).digest('hex'),
    journal_path: 'journal/0000000000000001.jsonl',
    journal_size: Number(size),
    journal_mtime_ns: String(mtimeNs)
  }
  const row = (id: string) => ({
    session_id: id,
    session: {
      id,
      createdAt: 1700000000000,
      updatedAt: 1700100000000,
      tokenUsage: { inputTokens: 1e6, cachedInputTokens: 5e5, outputTokens: 1e6 }
    },
    metadata: { active_model: 'historic', cwd: root },
    key
  })
  const catalog = join(dirname(dir), '.session-index.json'),
    config = join(home, 'config.toml')
  await writeFile(
    catalog,
    JSON.stringify({ catalog_version: 1, entries: [row('s'), row('deleted')] })
  )
  await writeFile(
    config,
    '[[models]]\nname="historic"\ninput_price=3\ncached_input_price=1\noutput_price=4\n'
  )
  const scan = (previous?: Awaited<ReturnType<typeof scanMistralVibeUsage>>) =>
    scanMistralVibeUsage([], [home], undefined, previous?.processedFiles, root)
  const first = await scan()
  expect(first.sessions.map((row) => row.sessionId)).toEqual(['s'])
  expect(first.sessions[0]).toMatchObject({
    estimatedCostUsd: 6,
    unpricedTokens: 0,
    eventCount: 0,
    primaryModel: 'historic',
    firstTimestamp: new Date(1700000000000).toISOString(),
    lastTimestamp: new Date(1700100000000).toISOString()
  })
  expect((await scan(first)).ledgerChanged).toBe(false)
  await link(config, join(root, 'outside-config'))
  const unpriced = await scan(first)
  expect(unpriced.sessions[0]).toMatchObject({ unpricedTokens: 2e6, estimatedCostUsd: 0 })
  await link(catalog, join(root, 'outside-index'))
  expect((await scan(unpriced)).sessions).toEqual([])
  await rm(join(root, 'outside-index'))
  await writeFile(journal, '{}\n{}\n')
  expect((await scan(first)).sessions).toEqual([])
})

it('uses legacy SessionLogger cumulative counts once, with recorded rates only when supported', async () => {
  const home = join(root, 'historical'),
    saveDir = join(home, 'logs', 'session')
  const id = '22222222-bbbb-4bbb-8bbb-000000000002',
    initial = join(saveDir, 'vibe_20261101_091510_22222222'),
    later = join(saveDir, 'session_20261102_091510_22222222')
  await mkdir(initial, { recursive: true })
  await mkdir(later, { recursive: true })
  const meta = {
    session_id: id,
    start_time: '2026-11-01T09:15:10.000Z',
    end_time: '2026-11-01T10:00:00.000Z',
    config: { active_model: 'historic' },
    environment: { working_directory: root },
    stats: {
      session_prompt_tokens: 1e6,
      session_cached_tokens: 25e4,
      session_completion_tokens: 1e6,
      input_price_per_million: 0,
      output_price_per_million: 2,
      cached_input_price_per_million: 0,
      session_cost: 999
    }
  }
  await writeFile(join(initial, 'meta.json'), JSON.stringify(meta))
  await writeFile(
    join(later, 'meta.json'),
    JSON.stringify({
      ...meta,
      end_time: '2026-11-02T10:00:00.000Z',
      stats: { ...meta.stats, session_prompt_tokens: 2e6 }
    })
  )
  const scan = (previous?: Awaited<ReturnType<typeof scanMistralVibeUsage>>) =>
    scanMistralVibeUsage([], [home], undefined, previous?.processedFiles, root)
  const old = await scan()
  expect(old.sessions).toHaveLength(1)
  expect(old.sessions[0]).toMatchObject({
    totalTokens: 3e6,
    totalCachedInputTokens: 25e4,
    estimatedCostUsd: 2,
    unpricedTokens: 175e4,
    eventCount: 0,
    primaryModel: 'historic'
  })
  expect((await scan(old)).ledgerChanged).toBe(false)
  await writeFile(join(home, 'config.toml'), '[models.historic]\ninput_price=0\noutput_price=4\n')
  const current = await scan(old)
  expect(current.sessions[0]).toMatchObject({ estimatedCostUsd: 4, unpricedTokens: 0 })
  await rm(join(later, 'meta.json'))
  const retained = await scan(current)
  expect(retained.sessions[0]).toMatchObject({
    totalTokens: 2e6,
    lastTimestamp: '2026-11-01T10:00:00.000Z',
    estimatedCostUsd: 4
  })
})
