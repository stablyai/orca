import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { appendVibeLedgerBatch } from './ledger-append'
import { openVibeLedger } from './ledger-database'
import { VibeLiveUsage } from './live-usage'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import { scanMistralVibeUsage } from './scanner'
import type { MistralVibeUsageParsedEvent } from './types'

let profile: string
let home: string
let projects: string[]
const counts = (input: number, cached: number, output = 0) => ({
  inputTokens: input * 1e6,
  cachedInputTokens: cached * 1e6,
  outputTokens: output * 1e6
})
const config = [
  '[models.first]',
  'input_price=2',
  'cached_input_price=1',
  'output_price=1',
  '[models.second]',
  'input_price=4',
  'cached_input_price=2',
  'output_price=2',
  '[models.third]',
  'input_price=6',
  'cached_input_price=3',
  'output_price=3'
].join('\n')

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'vibe-accounting-'))
  home = join(profile, 'home')
  projects = ['A', 'B', 'C'].map((name) => join(profile, name))
  await Promise.all([home, ...projects].map((path) => mkdir(path)))
  await writeFile(join(home, 'config.toml'), config)
})
afterEach(async () => {
  await rm(profile, { recursive: true, force: true })
})

function writer() {
  return new VibeLiveUsage(
    home,
    (error) => {
      throw error
    },
    appendVibeLedgerBatch,
    () => profile
  )
}
function record(
  usage: VibeLiveUsage,
  turnId: string,
  input: number,
  cached: number,
  day: number,
  output = 0
) {
  usage.record({
    sessionId: 'session',
    turnId,
    counts: counts(input, cached, output),
    at: new Date(2026, 10, day, 12).getTime(),
    model: ['first', 'second', 'third'][day - 1],
    cwd: projects[day - 1]
  })
}
type Scan = Awaited<ReturnType<typeof scanMistralVibeUsage>>
const scan = (previous?: Scan, homes = [home]) =>
  scanMistralVibeUsage(
    projects.map((path, i) => ({
      path,
      repoId: 'repo',
      worktreeId: String(i),
      displayName: String(i)
    })),
    homes,
    undefined,
    previous?.processedFiles,
    profile
  )
const report = ({ sessions, dailyAggregates }: Scan) => ({ sessions, dailyAggregates })

async function copyObservation(destination: string, turn: string, omitPreviousCounts = false) {
  const db = (await openVibeLedger(profile, home, false))!
  let event: MistralVibeUsageParsedEvent
  try {
    event = JSON.parse(
      String(db.prepare('SELECT body FROM events WHERE turn_id=?').get(turn)!.body)
    )
  } finally {
    db.close()
  }
  delete event.previousEventHash
  if (omitPreviousCounts) {
    delete event.previousCounts
  }
  const root = vibeLiveUsageRoot(destination)
  await mkdir(root, { recursive: true })
  await writeFile(join(root, `${vibeUsageHash(event.eventKey)}.json`), JSON.stringify(event))
}

it('keeps priced worktree ties identical across incremental, cold and imported rebuilds', async () => {
  const usage = writer()
  record(usage, 'one', 1, 0, 1)
  record(usage, 'two', 3, 0, 2)
  await usage.drain()
  const first = await scan()
  expect(first.sessions[0].primaryWorktreeId).toBe('1')
  usage.record({
    sessionId: 'session',
    turnId: 'three',
    counts: counts(4, 0),
    at: new Date(2026, 10, 3, 12).getTime(),
    model: 'first',
    cwd: projects[0]
  })
  await usage.drain()
  const warm = await scan(first)
  expect(warm.processedFiles[0].cursor?.rowid).toBe(3)
  expect(warm.sessions[0]).toMatchObject({
    primaryWorktreeId: '0',
    totalTokens: 4e6,
    estimatedCostUsd: 12,
    unpricedTokens: 0,
    eventCount: 3
  })
  expect(report(await scan())).toEqual(report(warm))
  await copyObservation(home, 'one')
  const rebuilt = await scan(warm)
  expect(rebuilt.processedFiles[0].cursor).toBeUndefined()
  expect(report(rebuilt)).toEqual(report(warm))
  expect(report(await scan(rebuilt))).toEqual(report(warm))
})

it.each(['same', 'before', 'after'] as const)(
  'retains linked rewind evidence with %s-home legacy copies and replay',
  async (placement) => {
    const usage = writer()
    usage.seed('session', counts(100, 40))
    record(usage, 'before-reset', 110, 44, 1)
    await usage.drain()
    usage.seed('session', counts(0, 0), 'rewind')
    record(usage, 'reset', 100, 20, 2)
    await usage.drain()
    const first = await scan()
    expect(first.sessions[0]).toMatchObject({
      totalTokens: 210e6,
      totalCachedInputTokens: 64e6,
      estimatedCostUsd: 376,
      unpricedTokens: 100e6,
      eventCount: 2
    })
    const destination =
      placement === 'same' ? home : join(profile, placement === 'before' ? 'a-copy' : 'z-copy')
    if (destination !== home) {
      await mkdir(destination)
      await writeFile(join(destination, 'config.toml'), config)
    }
    await copyObservation(destination, 'reset', placement === 'before')
    const homes = [destination, home]
    const imported = await scan(first, homes)
    expect(report(imported)).toEqual(report(first))
    expect(report(await scan(undefined, homes.toReversed()))).toEqual(report(first))
    const replay = writer()
    replay.seed('session', counts(0, 0))
    record(replay, 'reset', 100, 20, 2)
    await replay.drain()
    expect(report(await scan(imported, homes))).toEqual(report(first))
    if (destination !== home) {
      await writeFile(
        join(destination, 'config.toml'),
        config.replace('input_price=4', 'input_price=10')
      )
      const conflictingPrice = await scan(imported, homes)
      expect(conflictingPrice.sessions[0]).toMatchObject({
        totalTokens: 210e6,
        estimatedCostUsd: 56,
        unpricedTokens: 180e6
      })
    }
  }
)

it.each(['prefix', 'interior'] as const)(
  'retains the pre-reset range while pricing a trimmed %s overlap in its own buckets',
  async (shape) => {
    const fine = writer(),
      coarse = writer()
    fine.seed('session', shape === 'prefix' ? counts(100, 40, 20) : counts(105, 42, 21))
    coarse.seed('session', counts(100, 40, 20))
    record(fine, 'overlap', shape === 'prefix' ? 105 : 107, shape === 'prefix' ? 42 : 43, 1, 21)
    await fine.drain()
    record(coarse, 'overlap', 110, 44, 2, 22)
    await coarse.drain()
    coarse.seed('session', counts(0, 0), 'rewind')
    record(coarse, 'reset', 100, 20, 3, 10)
    await coarse.drain()
    const first = await scan()
    expect(first.sessions[0]).toMatchObject({
      totalTokens: 242e6,
      totalCachedInputTokens: 64e6,
      totalOutputTokens: 32e6,
      estimatedCostUsd: shape === 'prefix' ? 597 : 603,
      unpricedTokens: 120e6,
      eventCount: 2
    })
    expect(
      first.dailyAggregates
        .map((row) => [
          row.day,
          row.model,
          row.worktreeId,
          row.totalTokens,
          row.cachedInputTokens,
          row.estimatedCostUsd,
          row.unpricedTokens,
          row.eventCount
        ])
        .sort()
    ).toEqual(
      [
        [
          '2026-11-01',
          'first',
          '0',
          shape === 'prefix' ? 6e6 : 2e6,
          shape === 'prefix' ? 2e6 : 1e6,
          shape === 'prefix' ? 9 : 3,
          0,
          1
        ],
        ['2026-11-01', null, '0', 120e6, 40e6, 0, 120e6, 0],
        [
          '2026-11-02',
          'second',
          '1',
          shape === 'prefix' ? 6e6 : 10e6,
          shape === 'prefix' ? 2e6 : 3e6,
          shape === 'prefix' ? 18 : 30,
          0,
          0
        ],
        ['2026-11-03', 'third', '2', 110e6, 20e6, 570, 0, 1]
      ].sort()
    )
    expect(report(await scan(first))).toEqual(report(first))
    expect(report(await scan())).toEqual(report(first))
    await copyObservation(home, 'reset')
    expect(report(await scan(first))).toEqual(report(first))
    const replay = writer()
    replay.seed('session', shape === 'prefix' ? counts(100, 40, 20) : counts(105, 42, 21))
    record(replay, 'overlap', shape === 'prefix' ? 105 : 107, shape === 'prefix' ? 42 : 43, 1, 21)
    await replay.drain()
    expect(report(await scan(first))).toEqual(report(first))
  }
)

it('retains linked resets through overlapping branches without counting shared ranges twice', async () => {
  const append = (
    turnId: string,
    previous: number,
    next: number,
    day: number,
    heads: [string, string][] = []
  ) =>
    appendVibeLedgerBatch({
      userData: profile,
      home,
      openedAt: 0,
      heads,
      events: [
        {
          sessionId: 'session',
          turnId,
          eventKey: `session:${turnId}:${next * 1e6}:0`,
          timestamp: new Date(2026, 10, day, 12).toISOString(),
          cwd: projects[day - 1],
          model: ['first', 'second', 'third'][day - 1],
          previousCounts: counts(previous, 0),
          ...counts(next - previous, 0),
          totalTokens: (next - previous) * 1e6,
          reasoningOutputTokens: 0,
          token: `${turnId}-${next}`,
          receivedAt: day
        }
      ]
    })
  const initial = await append('initial', 1000, 1010, 1)
  await append('overlap', 0, 5, 2, initial)
  const coarse = await append('overlap', 0, 10, 2, initial)
  await append('reset', 0, 100, 3, coarse)
  const first = await scan()
  expect(first.sessions[0]).toMatchObject({
    totalTokens: 1120e6,
    estimatedCostUsd: 660,
    unpricedTokens: 1000e6,
    eventCount: 3
  })
  expect(report(await scan(first))).toEqual(report(first))
  await copyObservation(home, 'reset')
  expect(report(await scan())).toEqual(report(first))
})
