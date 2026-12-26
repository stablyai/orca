import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appendVibeLedgerBatch } from './ledger-append'
import { openVibeLedger, vibeLedgerPath } from './ledger-database'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import { scanMistralVibeUsage } from './scanner'
import { rollupIntegrity } from './ledger-scan-recovery'
import type { VibeLedgerEvent, VibeSessionRollup } from './types'

let root: string
let a: string
let b: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vibe-recovery-accounting-'))
  a = join(root, 'a')
  b = join(root, 'b')
  await Promise.all([a, b].map((p) => mkdir(p)))
  for (const home of [a, b]) {
    await writeFile(
      join(home, 'config.toml'),
      '[models.model]\ninput_price=2\ncached_input_price=1\noutput_price=4\n'
    )
  }
  vi.stubEnv('TZ', 'UTC')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
const event = (turn: string, before: number, after: number): VibeLedgerEvent => ({
  sessionId: 's',
  turnId: turn,
  eventKey: `s:${turn}:${after}:0`,
  timestamp: '2026-01-02T00:30:00.000Z',
  cwd: null,
  model: 'model',
  previousCounts: { inputTokens: before, outputTokens: 0, cachedInputTokens: 0 },
  inputTokens: after - before,
  outputTokens: 0,
  cachedInputTokens: 0,
  totalTokens: after - before,
  reasoningOutputTokens: 0
})
const append = (home: string, row: VibeLedgerEvent, heads: [string, string][] = []) =>
  appendVibeLedgerBatch({
    home,
    userData: root,
    openedAt: 0,
    heads,
    events: [{ ...row, token: row.eventKey, receivedAt: 1 }]
  })
const scan = (previousFiles: VibeSessionRollup[] = [], homes = [a, b]) =>
  scanMistralVibeUsage([], homes, undefined, previousFiles, root)
const report = (result: Awaited<ReturnType<typeof scan>>) => ({
  sessions: result.sessions,
  dailyAggregates: result.dailyAggregates
})

it('refreshes unchanged projection ownership before retaining a corrupt ledger', async () => {
  const store = join(a, 'logs', 'session', 'unified', 's')
  const generation = '0000000000000001'
  await mkdir(join(store, 'generations', generation), { recursive: true })
  await writeFile(
    join(store, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: 's',
      generation
    })
  )
  await writeFile(
    join(store, 'generations', generation, 'projection-state.json'),
    JSON.stringify({
      session_id: 's',
      session_api: { agent_config: { workdir: null } },
      snapshot: {
        session: {
          id: 's',
          createdAt: 1000,
          updatedAt: 2000,
          tokenUsage: { inputTokens: 5, outputTokens: 0 }
        }
      }
    })
  )
  await append(a, event('one', 5, 8))
  const cold = await scan()
  expect(cold.processedFiles[0].readingHomes).toEqual([vibeUsageHash(a)])
  await mkdir(join(b, 'logs', 'session', 'unified'), { recursive: true })
  await rename(store, join(b, 'logs', 'session', 'unified', 's'))
  const moved = await scan(cold.processedFiles)
  expect(report(moved)).toEqual(report(cold))
  expect(moved.processedFiles[0].readingHomes).toEqual([vibeUsageHash(b)])
  expect(moved.processedFiles[0].integrity).toBe(rollupIntegrity(moved.processedFiles[0]))
  const durable = JSON.parse(JSON.stringify(moved.processedFiles))
  await writeFile(vibeLedgerPath(root, a), 'broken SQLite')
  expect((await scan(durable, [a])).sessions).toEqual([])
})

it('retries incomplete durable recovery evidence while unchanged healthy copies stay valid', async () => {
  await append(a, event('one', 0, 3))
  const head = await append(b, event('one', 0, 3))
  const path = `${vibeLedgerPath(root, a)}.recovery`
  await mkdir(path)
  const first = await scan()
  expect(first.scanWarning).toContain('shared-session recovery copy could not be saved')
  expect(first.processedFiles[0].recoverySources?.[vibeUsageHash(a)]).toBeUndefined()
  const durable = JSON.parse(JSON.stringify(first.processedFiles))
  const stillBlocked = await scan(durable)
  expect(stillBlocked.scanWarning).toContain('shared-session recovery copy could not be saved')
  expect(report(stillBlocked)).toEqual(report(first))
  await rm(path, { recursive: true })
  const repaired = await scan(JSON.parse(JSON.stringify(stillBlocked.processedFiles)))
  expect(repaired.scanWarning).toBeNull()
  const revision = repaired.processedFiles[0].recoverySources?.[vibeUsageHash(a)]
  expect(revision).toBeTypeOf('string')
  const db = (await openVibeLedger(root, a, false, true))!
  try {
    expect(db.prepare('SELECT revision FROM sessions WHERE id=?').get('s')?.revision).toBe(revision)
    expect(db.prepare('SELECT count(*) AS n FROM legacy').get()?.n).toBe(1)
  } finally {
    db.close()
  }
  expect((await scan(repaired.processedFiles)).ledgerChanged).toBe(false)
  const original = await readFile(vibeLedgerPath(root, a))
  await writeFile(vibeLedgerPath(root, a), 'broken SQLite')
  await append(b, event('two', 3, 5), head)
  const recovered = await scan(repaired.processedFiles)
  expect(recovered.sessions[0]).toMatchObject({ totalTokens: 5, eventCount: 2 })
  await writeFile(vibeLedgerPath(root, a), original)
  expect(report(await scan())).toEqual(report(recovered))
})

it.each(['unknown', 'adjacent', 'zero'] as const)(
  'preserves adjacent input deltas with %s cached priors',
  async (prior) => {
    await mkdir(vibeLiveUsageRoot(a), { recursive: true })
    for (const [before, after, priorCache, cached] of [
      [0, 3, 0, 2],
      [3, 5, 2, 1]
    ]) {
      const row = { ...event('one', before, after), cachedInputTokens: cached }
      const { previousCounts: _prior, ...withoutPrior } = row
      await writeFile(
        join(vibeLiveUsageRoot(a), `${vibeUsageHash(row.eventKey)}.json`),
        JSON.stringify(
          prior === 'unknown'
            ? withoutPrior
            : {
                ...row,
                previousCounts: {
                  ...row.previousCounts,
                  cachedInputTokens: prior === 'zero' ? 0 : priorCache
                }
              }
        )
      )
    }
    const cold = await scan()
    expect(cold.sessions[0]).toMatchObject({
      totalTokens: 5,
      totalCachedInputTokens: prior === 'zero' ? 2 : 3,
      eventCount: 1
    })
    expect(cold.sessions[0].estimatedCostUsd).toBeCloseTo(
      prior === 'zero' ? 0.000008 : 0.000007,
      12
    )
    expect(cold.dailyAggregates[0]).toMatchObject({
      day: '2026-01-02',
      model: 'model',
      totalTokens: 5,
      cachedInputTokens: prior === 'zero' ? 2 : 3
    })
    expect(report(await scan(cold.processedFiles))).toEqual(report(cold))
  }
)

it('reconciles a provably zero legacy cached prior with an independent overlapping observation', async () => {
  const { previousCounts: _prior, ...legacy } = event('one', 0, 3)
  legacy.cachedInputTokens = 2
  await mkdir(vibeLiveUsageRoot(a), { recursive: true })
  await writeFile(
    join(vibeLiveUsageRoot(a), `${vibeUsageHash(legacy.eventKey)}.json`),
    JSON.stringify(legacy)
  )
  await append(b, { ...event('one', 0, 4), cachedInputTokens: 2 })
  const cold = await scan()
  expect(cold.sessions[0]).toMatchObject({
    totalInputTokens: 4,
    totalCachedInputTokens: 2,
    eventCount: 1
  })
  expect(cold.sessions[0].estimatedCostUsd).toBeCloseTo(0.000006, 12)
  expect(cold.dailyAggregates[0]).toMatchObject({
    totalTokens: 4,
    cachedInputTokens: 2,
    eventCount: 1
  })
  expect(report(await scan(cold.processedFiles))).toEqual(report(cold))
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'retains a denied native-only owner as healthy usage advances, until repair or account removal',
  async () => {
    const account = join(
      root,
      'managed-data-accounts',
      'mistral-vibe',
      '11111111-1111-4111-8111-111111111111'
    )
    const home = join(account, 'data')
    const dir = join(home, 'logs', 'session', 'unified', 's')
    const generation = '0000000000000001'
    const gen = join(dir, 'generations', generation)
    await mkdir(gen, { recursive: true })
    await writeFile(
      join(dir, 'CURRENT'),
      JSON.stringify({
        store_format: 'mistral.vibe.unified-session-store/v1',
        session_id: 's',
        generation
      })
    )
    const setNative = (inputTokens: number) =>
      writeFile(
        join(gen, 'projection-state.json'),
        JSON.stringify({
          session_id: 's',
          session_api: {
            agent_config: { workdir: home, completion: { model: 'model' } },
            turn_outcomes: { first: {} }
          },
          snapshot: {
            session: {
              id: 's',
              createdAt: 1000,
              updatedAt: 2000,
              tokenUsage: { inputTokens, outputTokens: 0, cachedInputTokens: 2 }
            }
          }
        })
      )
    await setNative(5)
    const independent = (n: number) => ({
      ...event('other', 0, n),
      sessionId: 'healthy',
      eventKey: `healthy:other:${n}:0`,
      timestamp: '2026-01-03T00:30:00.000Z'
    })
    await append(b, independent(4))
    const initial = await scan([], [home, b])
    const previous = initial.processedFiles
    const totals = (result: typeof initial) =>
      Object.fromEntries(
        result.sessions.map((row) => [row.sessionId, [row.totalTokens, row.totalCachedInputTokens]])
      )
    expect(totals(initial)).toEqual({ s: [5, 2], healthy: [4, 0] })
    expect(previous.find((row) => row.id === 's')?.ledgerHomes).toEqual([])
    try {
      await chmod(account, 0)
      await append(b, independent(7))
      const denied = await scan(previous, [b, home])
      expect(totals(denied)).toEqual({ s: [5, 2], healthy: [7, 0] })
      expect(denied.scanWarning).toContain(home)
      const older = previous.map(({ recoveryReading: _reading, ...row }) => ({
        ...row,
        integrity: rollupIntegrity(row)
      }))
      expect(totals(await scan(older, [b, home]))).toEqual(totals(denied))
      const appended = event('second', 5, 8)
      appended.previousCounts.cachedInputTokens = 2
      await append(b, { ...appended, cachedInputTokens: 1 })
      const shared = await scan(denied.processedFiles, [b, home])
      expect(totals(shared)).toEqual({ s: [8, 3], healthy: [7, 0] })
      expect(shared.sessions.find((row) => row.sessionId === 's')?.eventCount).toBe(1)
      const replay = await scan(JSON.parse(JSON.stringify(shared.processedFiles)), [b, home])
      expect(report(replay)).toEqual(report(shared))
      expect(replay.scanWarning).toContain(home)
      await chmod(account, 0o700)
      const repaired = await scan(replay.processedFiles, [b, home])
      expect(report(repaired)).toEqual(report(await scan([], [b, home])))
      expect(report(repaired)).toEqual(report(shared))
      expect(repaired.scanWarning).toBeNull()
      await setNative(11)
      expect(totals(await scan(repaired.processedFiles, [b, home])).s[0]).toBe(11)
      await chmod(account, 0)
      const removed = await scan(denied.processedFiles, [b])
      expect(report(removed)).toEqual(report(await scan([], [b])))
      expect(removed.scanWarning).toBeNull()
      expect((await scan(previous, [])).sessions).toEqual([])
    } finally {
      await chmod(account, 0o700)
    }
  }
)

it('keeps verified native totals when an unrelated empty account is added during corruption', async () => {
  const dir = join(a, 'logs', 'session', 'unified', 's', 'generations', '0000000000000001')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, '..', '..', 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: 's',
      generation: '0000000000000001'
    })
  )
  await writeFile(
    join(dir, 'projection-state.json'),
    JSON.stringify({
      session_id: 's',
      session_api: { agent_config: { workdir: null } },
      snapshot: {
        session: {
          id: 's',
          createdAt: 1000,
          updatedAt: 2000,
          tokenUsage: { inputTokens: 5, outputTokens: 0 }
        }
      }
    })
  )
  await append(a, event('one', 5, 8))
  const cold = await scan([], [a])
  expect(cold.sessions[0].totalTokens).toBe(8)
  await writeFile(vibeLedgerPath(root, a), 'broken SQLite')
  const added = await scan(cold.processedFiles)
  expect(added.sessions[0].totalTokens).toBe(8)
  expect(added.scanWarning).toContain(a)
  const legacy = cold.processedFiles.map(
    ({
      readingHomes: _owners,
      timeZone: _zone,
      recoverySources: _sources,
      recoveryReading: _reading,
      ...row
    }) => ({ ...row, integrity: rollupIntegrity(row) })
  )
  expect((await scan(legacy)).sessions[0].totalTokens).toBe(8)
  expect((await scan(legacy, [b])).sessions).toEqual([])
  expect((await scan(cold.processedFiles, [b])).sessions).toEqual([])
})

it('reconciles healthy shared-session appends with the failed owner copy without double counting', async () => {
  await append(a, event('one', 0, 3))
  const head = await append(b, event('one', 0, 3))
  const cold = await scan()
  const bytes = await readFile(vibeLedgerPath(root, a))
  await writeFile(vibeLedgerPath(root, a), 'broken SQLite')
  await append(b, event('two', 3, 5), head)
  const degraded = await scan(cold.processedFiles)
  expect(degraded.sessions[0]).toMatchObject({ totalTokens: 5, eventCount: 2 })
  expect(degraded.sessions[0].estimatedCostUsd).toBeCloseTo(0.00001, 12)
  expect(degraded.scanWarning).toContain(a)
  expect(report(await scan(degraded.processedFiles))).toEqual(report(degraded))
  expect(report(await scan(degraded.processedFiles, [b]))).toEqual(report(degraded))
  await writeFile(vibeLedgerPath(root, a), bytes)
  expect(report(await scan(degraded.processedFiles))).toEqual(report(await scan()))
})

it('withholds old-timezone daily buckets during corruption and rebuilds them on recovery', async () => {
  await append(a, event('one', 0, 3))
  const cold = await scan()
  expect(cold.dailyAggregates[0].day).toBe('2026-01-02')
  const bytes = await readFile(vibeLedgerPath(root, a))
  await writeFile(vibeLedgerPath(root, a), 'broken SQLite')
  vi.stubEnv('TZ', 'America/Los_Angeles')
  const degraded = await scan(cold.processedFiles)
  expect(degraded.sessions[0].totalTokens).toBe(3)
  expect(degraded.dailyAggregates).toEqual([])
  expect(degraded.scanWarning).toContain('daily breakdown unavailable')
  await writeFile(vibeLedgerPath(root, a), bytes)
  const recovered = await scan(degraded.processedFiles)
  expect(recovered.dailyAggregates[0].day).toBe('2026-01-01')
  expect(report(recovered)).toEqual(report(await scan()))
})

it('preserves copied overlaps, linked rewinds, cache tokens and priced daily attribution during recovery', async () => {
  const refs = [a, b].map((path, i) => ({
    path,
    repoId: 'repo',
    worktreeId: String(i),
    displayName: String(i)
  }))
  const run = (previousFiles: VibeSessionRollup[] = []) =>
    scanMistralVibeUsage(refs, [a, b], undefined, previousFiles, root)
  const first = { ...event('one', 0, 3), cwd: a, cachedInputTokens: 1 }
  await append(a, first)
  let head = await append(b, first)
  const initial = await run()
  const bytes = await readFile(vibeLedgerPath(root, a))
  await writeFile(vibeLedgerPath(root, a), 'corrupt ledger')
  head = await append(
    b,
    { ...event('one', 0, 5), cwd: b, cachedInputTokens: 2, timestamp: '2026-01-03T00:30:00.000Z' },
    head
  )
  await append(
    b,
    {
      ...event('reset', 0, 7),
      cwd: b,
      cachedInputTokens: 2,
      timestamp: '2026-01-04T00:30:00.000Z'
    },
    head
  )
  const recovered = await run(initial.processedFiles)
  expect(recovered.sessions[0]).toMatchObject({
    totalTokens: 12,
    totalCachedInputTokens: 4,
    eventCount: 2
  })
  expect(recovered.sessions[0].estimatedCostUsd).toBeCloseTo(0.00002, 12)
  expect(
    recovered.dailyAggregates.map((row) => [
      row.day,
      row.model,
      row.worktreeId,
      row.totalTokens,
      row.cachedInputTokens
    ])
  ).toEqual([
    ['2026-01-02', 'model', '0', 3, 1],
    ['2026-01-03', 'model', '1', 2, 1],
    ['2026-01-04', 'model', '1', 7, 2]
  ])
  expect(report(await run(recovered.processedFiles))).toEqual(report(recovered))
  await writeFile(
    join(a, 'config.toml'),
    '[models.model]\ninput_price=9\ncached_input_price=1\noutput_price=4\n'
  )
  const repriced = await run(recovered.processedFiles)
  expect(repriced.sessions[0].estimatedCostUsd).toBeCloseTo(0.000016, 12)
  expect(repriced.sessions[0].unpricedTokens).toBe(2)
  await writeFile(vibeLedgerPath(root, a), bytes)
  expect(report(await run())).toEqual(report(repriced))
})
