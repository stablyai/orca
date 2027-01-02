import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { scanMistralVibeUsage } from './scanner'
import { readVibeSession } from './session-reader'
import { RetryableVibeLedgerError } from './ledger-write-error'
import { VibeLiveUsage } from './live-usage'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import { appendVibeLedgerBatch } from './ledger-append'
import { openVibeLedger } from './ledger-database'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { MistralVibeUsageParsedEvent } from './types'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vibe-analytics-'))
  roots.push(directory)
  return directory
}

let profile: string
beforeEach(async () => {
  profile = await root()
  installFakeAppEnvironment({ getPath: () => profile })
})

function writer(home: string) {
  return new VibeLiveUsage(
    home,
    (error) => {
      throw error
    },
    appendVibeLedgerBatch
  )
}

async function copyToV1(home: string, destination: string, omitPreviousCounts: boolean) {
  const db = (await openVibeLedger(profile, home, false))!
  const ledger = vibeLiveUsageRoot(destination)
  await mkdir(ledger, { recursive: true })
  try {
    for (const row of db.prepare('SELECT body FROM events').all()) {
      const event: MistralVibeUsageParsedEvent = JSON.parse(String(row.body))
      delete event.previousEventHash
      if (omitPreviousCounts) {
        delete event.previousCounts
      }
      await writeFile(join(ledger, `${vibeUsageHash(event.eventKey)}.json`), JSON.stringify(event))
    }
  } finally {
    db.close()
  }
}

async function save(
  home: string,
  id: string,
  input: number,
  output: number,
  cached: number,
  updatedAt: number
) {
  const directory = join(home, 'logs', 'session', 'unified', id)
  const generation = '0000000000000001'
  await mkdir(join(directory, 'generations', generation), { recursive: true })
  await writeFile(
    join(directory, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: id,
      generation
    })
  )
  await writeFile(
    join(directory, 'generations', generation, 'projection-state.json'),
    JSON.stringify({
      session_id: id,
      session_api: {
        agent_config: { workdir: home, completion: { model: 'mistral-large' } },
        turn_outcomes: { turn1: {} }
      },
      snapshot: {
        session: {
          id,
          createdAt: 1796817600000,
          updatedAt,
          tokenUsage: { inputTokens: input, outputTokens: output, cachedInputTokens: cached }
        }
      }
    })
  )
  return directory
}

it('replaces copied session snapshots instead of summing them, including cache only once', async () => {
  const home = await root()
  const copy = await root()
  await save(home, 'one', 100, 20, 60, 1796817600000)
  await save(copy, 'one', 200, 30, 150, 1796821200000)
  await save(home, 'two', 50, 10, 0, 1796817600000)
  const result = await scanMistralVibeUsage([], [home, copy, home])
  expect(result.sessions.map((session) => [session.sessionId, session.totalTokens])).toEqual([
    ['one', 230],
    ['two', 60]
  ])
  expect(result.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(290)
  expect(result.dailyAggregates.reduce((sum, day) => sum + day.cachedInputTokens, 0)).toBe(150)
  expect(result.sessions[0].primaryModel).toBe('mistral-large')
  expect(result.sessions[0].eventCount).toBe(1)
})

it('rejects a generation pointer that escapes the session directory', async () => {
  const home = await root()
  const directory = await save(home, 'one', 100, 20, 0, 1796817600000)
  await writeFile(
    join(directory, 'CURRENT'),
    JSON.stringify({
      store_format: 'mistral.vibe.unified-session-store/v1',
      session_id: 'one',
      generation: '../../outside'
    })
  )
  await expect(readVibeSession(directory)).rejects.toThrow()
})

it('drops unreadable session totals on warm refresh, publishes healthy changes and retries after repair', async () => {
  const damaged = await root()
  const healthy = await root()
  const time = 1796817600000
  const session = await save(damaged, 'old', 30, 2, 0, time)
  await save(healthy, 'good', 10, 0, 0, time)
  const usage = writer(healthy)
  usage.seed('good', { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })
  usage.record({
    sessionId: 'good',
    turnId: 'turn1',
    model: 'mistral-large',
    cwd: healthy,
    at: time,
    counts: { inputTokens: 1, outputTokens: 0, cachedInputTokens: 0 }
  })
  await usage.drain()
  const scan = (previous?: Awaited<ReturnType<typeof scanMistralVibeUsage>>) =>
    scanMistralVibeUsage([], [damaged, healthy], undefined, previous?.processedFiles)
  const cold = await scan()
  expect(cold.processedFiles).toHaveLength(2)
  expect(cold.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(42)

  const pointer = join(session, 'CURRENT')
  await rename(pointer, join(session, 'saved-pointer'))
  await mkdir(pointer)
  await save(healthy, 'good', 20, 1, 0, time)
  const warm = await scan(cold)
  expect(warm.sessions.map((row) => [row.sessionId, row.totalTokens])).toEqual([['good', 21]])
  expect(warm.dailyAggregates.map((day) => day.totalTokens)).toEqual([21])

  await rm(pointer, { recursive: true })
  await rename(join(session, 'saved-pointer'), pointer)
  const repaired = await scan(warm)
  expect(repaired.sessions.map((row) => [row.sessionId, row.totalTokens]).sort()).toEqual([
    ['good', 21],
    ['old', 32]
  ])
  expect(repaired.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(53)
})

it('persists per-turn model usage across restarts without recounting snapshots or losing spent tokens on rewind', async () => {
  const home = await root()
  const usage = writer(home)
  usage.seed('one', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 })
  const observation = {
    sessionId: 'one',
    turnId: 'turn2',
    model: 'devstral',
    cwd: home,
    at: 1796904000000,
    counts: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 90 }
  }
  usage.record(observation)
  usage.record(observation)
  usage.seed('one', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 })
  usage.record({ ...observation, turnId: 'stale-replay' })
  await usage.drain()
  const resumed = writer(home)
  resumed.seed('one', observation.counts)
  resumed.record({
    ...observation,
    turnId: 'turn3',
    model: 'mistral-large',
    at: 1796990400000,
    counts: { inputTokens: 240, outputTokens: 40, cachedInputTokens: 100 }
  })
  await resumed.drain()
  await save(home, 'one', 240, 40, 100, 1796990400000)
  const scanned = await scanMistralVibeUsage([], [home, home])
  expect(scanned.processedFiles).toHaveLength(1)
  expect(scanned.sessions.map((session) => [session.sessionId, session.totalTokens])).toEqual([
    ['one', 280]
  ])
  expect(scanned.dailyAggregates.reduce((sum, day) => sum + day.cachedInputTokens, 0)).toBe(100)
  expect(scanned.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(280)
  await save(home, 'one', 100, 20, 60, 1796990400000)
  const rewound = await scanMistralVibeUsage([], [home], undefined, scanned.processedFiles)
  expect(rewound.sessions[0]).toMatchObject({ totalTokens: 280, totalCachedInputTokens: 100 })
  expect(rewound.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(280)

  resumed.seed('one', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 60 }, 'rewind')
  resumed.record({
    ...observation,
    turnId: 'after-rewind',
    at: 1796990500000,
    counts: { inputTokens: 110, outputTokens: 21, cachedInputTokens: 61 }
  })
  await resumed.drain()
  await save(home, 'one', 110, 21, 61, 1796990500000)
  const continued = await scanMistralVibeUsage([], [home])
  expect(continued.sessions[0]).toMatchObject({ totalTokens: 291, totalCachedInputTokens: 101 })

  const old = await root()
  await copyToV1(home, old, true)
  await save(old, 'one', 110, 21, 61, 1796990500000)
  const legacy = await scanMistralVibeUsage([], [old])
  expect(legacy.sessions[0].totalTokens).toBe(291)
})

it('reconciles by observation order while billing each delta on its provider date', async () => {
  const home = await root()
  const create = () => writer(home)
  const counts = (inputTokens: number) => ({ inputTokens, outputTokens: 0, cachedInputTokens: 0 })
  const record = (usage: VibeLiveUsage, turnId: string, value: number, day: number) =>
    usage.record({
      sessionId: 'clock',
      turnId,
      model: 'sample',
      cwd: home,
      at: new Date(2026, 11, day, 12).getTime(),
      counts: counts(value)
    })
  const usage = create()
  record(usage, 'one', 1, 4)
  record(usage, 'two', 3, 3)
  await usage.drain()
  const initial = await scanMistralVibeUsage([], [home])
  expect(initial.sessions[0].totalTokens).toBe(3)
  expect(initial.dailyAggregates.map((d) => [d.day, d.totalTokens]).sort()).toEqual([
    ['2026-12-03', 2],
    ['2026-12-04', 1]
  ])
  const old = await root()
  await copyToV1(home, old, false)
  const imported = await scanMistralVibeUsage([], [old])
  expect(imported.sessions).toEqual(initial.sessions)
  expect(imported.dailyAggregates).toEqual(initial.dailyAggregates)
  const resumed = create()
  resumed.seed('clock', counts(8))
  record(resumed, 'three', 9, 2)
  resumed.seed('clock', counts(0), 'rewind')
  record(resumed, 'four', 2, 1)
  await resumed.drain()
  const continued = await scanMistralVibeUsage([], [home], undefined, initial.processedFiles)
  expect(continued.sessions[0].totalTokens).toBe(11)
  expect(continued.dailyAggregates.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(11)
  const afterRestart = create()
  afterRestart.seed('clock', counts(0), 'rewind')
  record(afterRestart, 'five', 2, 1)
  afterRestart.seed('clock', counts(8))
  record(afterRestart, 'three', 9, 2)
  await afterRestart.drain()
  expect((await scanMistralVibeUsage([], [home])).sessions[0].totalTokens).toBe(13)
})

it('keeps bounded, deduplicated observations across warm scans, replacement and deletion', async () => {
  const home = await root()
  const other = await root()
  const ledger = vibeLiveUsageRoot(home)
  const copy = vibeLiveUsageRoot(other)
  await Promise.all([mkdir(ledger, { recursive: true }), mkdir(copy, { recursive: true })])
  const event = {
    sessionId: 'session',
    turnId: 'turn',
    eventKey: 'session:turn:100:20',
    timestamp: '2026-03-15T12:00:00.000Z',
    cwd: home,
    model: 'first',
    inputTokens: 100,
    cachedInputTokens: 15,
    outputTokens: 20,
    reasoningOutputTokens: 0,
    totalTokens: 120
  }
  const name = (key: string) => `${createHash('sha256').update(key).digest('hex')}.json`
  const original = join(ledger, name(event.eventKey))
  const duplicate = join(copy, name(event.eventKey))
  await writeFile(original, JSON.stringify(event))
  await copyFile(original, duplicate)
  await writeFile(
    join(ledger, name('oversized')),
    JSON.stringify({ ...event, eventKey: 'oversized', cwd: 'a'.repeat(65_536) })
  )
  await writeFile(
    join(ledger, name('wrong totals')),
    JSON.stringify({ ...event, eventKey: 'wrong totals', totalTokens: 42 })
  )
  await writeFile(join(ledger, name('broken')), '{')
  await mkdir(join(ledger, name('directory')))
  const cold = await scanMistralVibeUsage([], [home, other])
  expect(cold.sessions).toHaveLength(1)
  expect(cold.sessions[0]).toMatchObject({
    totalTokens: 120,
    eventCount: 1,
    totalCachedInputTokens: 15,
    primaryModel: 'first'
  })
  const warm = await scanMistralVibeUsage([], [other, home], undefined, cold.processedFiles)
  expect(warm.ledgerChanged).toBe(false)
  expect(warm.dailyAggregates).toEqual(cold.dailyAggregates)

  const replacement = JSON.stringify({
    ...event,
    timestamp: '2026-03-15T11:00:00.000Z',
    model: 'other'
  })
  await writeFile(`${original}.tmp`, replacement)
  await rename(`${original}.tmp`, original)
  const changed = await scanMistralVibeUsage([], [home, other], undefined, warm.processedFiles)
  expect(changed.ledgerChanged).toBe(true)
  expect(changed.sessions[0]).toMatchObject({
    firstTimestamp: '2026-03-15T11:00:00.000Z',
    primaryModel: 'other',
    totalTokens: 120,
    eventCount: 1
  })
  await rm(original)
  const remaining = await scanMistralVibeUsage([], [home, other], undefined, changed.processedFiles)
  expect(remaining.sessions[0]).toMatchObject({
    firstTimestamp: event.timestamp,
    primaryModel: 'first',
    totalTokens: 120,
    eventCount: 1
  })
  await rm(duplicate)
  const deleted = await scanMistralVibeUsage([], [home, other], undefined, remaining.processedFiles)
  expect(deleted.ledgerChanged).toBe(true)
  expect(deleted.sessions).toEqual([])
  expect(deleted.dailyAggregates).toEqual([])
})

it('counts one turn across model switches and midnight while keeping each token delta in its bucket', async () => {
  const home = await root()
  const usage = writer(home)
  const at = new Date(2026, 11, 8, 23, 58).getTime()
  usage.seed('example', { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })
  for (const [minutes, model] of [
    [0, 'first'],
    [1, 'second'],
    [3, 'first']
  ] as const) {
    usage.record({
      sessionId: 'example',
      turnId: 'one-turn',
      cwd: home,
      model,
      at: minutes < 2 ? at : at + minutes * 60_000,
      counts: {
        inputTokens: 10 * (minutes + 1),
        outputTokens: minutes + 1,
        cachedInputTokens: minutes + 1
      }
    })
  }
  await usage.drain()
  const result = await scanMistralVibeUsage([], [home])
  expect(result.sessions[0]).toMatchObject({
    eventCount: 1,
    totalTokens: 44,
    totalCachedInputTokens: 4
  })
  expect(
    result.dailyAggregates
      .map((row) => [row.day, row.model, row.totalTokens, row.eventCount])
      .sort()
  ).toEqual([
    ['2026-12-08', 'first', 11, 1],
    ['2026-12-08', 'second', 11, 0],
    ['2026-12-09', 'first', 22, 0]
  ])
})

it('reconciles retries, overlapping connections and late version-one publications across accounts', async () => {
  const home = await root()
  const other = await root()
  let lostAcknowledgements = 3
  const recovered = Promise.withResolvers<void>()
  const coarse = new VibeLiveUsage(
    home,
    (error) => {
      if (!(error instanceof RetryableVibeLedgerError)) {
        recovered.reject(error)
      }
    },
    async (batch) => {
      const result = await appendVibeLedgerBatch(batch)
      if (lostAcknowledgements-- > 0) {
        throw new RetryableVibeLedgerError('simulated lost acknowledgement after commit')
      }
      recovered.resolve()
      return result
    }
  )
  const at = new Date(2026, 11, 8, 12).getTime()
  const observe = (usage: VibeLiveUsage, value: number) =>
    usage.record({
      sessionId: 'session',
      turnId: 'one',
      cwd: home,
      model: 'vibe',
      at: at + value,
      counts: { inputTokens: value, outputTokens: value, cachedInputTokens: value }
    })
  const fine = writer(home)
  observe(coarse, 3)
  observe(fine, 1)
  await Promise.all([recovered.promise, fine.drain()])
  const initial = await scanMistralVibeUsage([], [home, other])
  expect(initial.sessions[0]).toMatchObject({
    totalTokens: 6,
    totalCachedInputTokens: 3,
    eventCount: 1
  })
  await copyToV1(home, other, false)
  const legacy = {
    sessionId: 'session',
    turnId: 'two',
    eventKey: 'session:two:5:4',
    timestamp: new Date(at + 4).toISOString(),
    model: 'other-model',
    cwd: other,
    inputTokens: 2,
    outputTokens: 1,
    cachedInputTokens: 1,
    totalTokens: 3,
    reasoningOutputTokens: 0,
    previousCounts: { inputTokens: 3, outputTokens: 3, cachedInputTokens: 3 }
  }
  await writeFile(
    join(vibeLiveUsageRoot(other), `${vibeUsageHash(legacy.eventKey)}.json`),
    JSON.stringify(legacy)
  )
  const merged = await scanMistralVibeUsage([], [home, other], undefined, initial.processedFiles)
  expect(merged.sessions[0]).toMatchObject({
    totalTokens: 9,
    totalCachedInputTokens: 4,
    eventCount: 2
  })
  expect(
    merged.dailyAggregates.map((row) => [row.model, row.totalTokens, row.eventCount]).sort()
  ).toEqual([
    ['other-model', 3, 1],
    ['vibe', 6, 1]
  ])
  expect(
    await scanMistralVibeUsage([], [home, other], undefined, merged.processedFiles)
  ).toMatchObject({ ledgerChanged: false })
})

it('isolates host profiles and removes the managed ledger when its account is removed', async () => {
  const { ManagedDataAccountService } = await import('../../managed-data-accounts/service')
  const { vibeLedgerPath } = await import('./ledger-database')
  const { stat, access } = await import('node:fs/promises')
  const { dirname } = await import('node:path')
  const systemHome = await root()
  await writeFile(join(systemHome, '.env'), 'MISTRAL_API_KEY="synthetic-key"')
  await writeFile(join(systemHome, 'auth_mechanism.json'), '{"version":1,"mechanism":"api_key"}')
  const accounts = new ManagedDataAccountService(join(profile, 'managed-data-accounts'))
  const account = await accounts.add('mistral-vibe', systemHome, 'Synthetic')
  const managedHome = accounts.launchEnvironment('mistral-vibe').VIBE_HOME
  const input = {
    sessionId: 's',
    turnId: 'one',
    cwd: systemHome,
    model: 'vibe',
    at: 1796817600000,
    counts: { inputTokens: 3, outputTokens: 1, cachedInputTokens: 1 }
  }
  const a = writer(systemHome),
    b = writer(managedHome)
  a.record(input)
  b.record(input)
  b.record({ ...input, sessionId: 'other' })
  await Promise.all([a.drain(), b.drain()])
  const initial = await scanMistralVibeUsage([], [systemHome, managedHome])
  expect(initial.sessions).toHaveLength(2)
  expect(
    (await scanMistralVibeUsage([], [systemHome], undefined, initial.processedFiles, await root()))
      .sessions
  ).toEqual([])
  const database = vibeLedgerPath(profile, managedHome)
  if (process.platform !== 'win32') {
    expect((await stat(dirname(database))).mode & 0o777).toBe(0o700)
    expect((await stat(database)).mode & 0o777).toBe(0o600)
    expect((await stat(`${database}.recovery`)).mode & 0o777).toBe(0o600)
  }
  await expect(access(vibeLiveUsageRoot(systemHome))).rejects.toMatchObject({ code: 'ENOENT' })
  await accounts.remove('mistral-vibe', account.activeAccountId!)
  await expect(access(database)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(access(`${database}.recovery`)).rejects.toMatchObject({ code: 'ENOENT' })
  b.record({
    ...input,
    sessionId: 'other',
    turnId: 'two',
    counts: { inputTokens: 4, outputTokens: 1, cachedInputTokens: 1 }
  })
  await expect(b.drain()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(
    (await scanMistralVibeUsage([], [systemHome], undefined, initial.processedFiles)).sessions.map(
      (row) => row.sessionId
    )
  ).toEqual(['s'])
})

it('resumes an immutable ledger prefix and rebuilds after a database restore or a damaged rollup', async () => {
  const { vibeLedgerPath } = await import('./ledger-database')
  const home = await root()
  const u = writer(home)
  const record = (n: number) =>
    u.record({
      sessionId: 's',
      turnId: 'one',
      cwd: home,
      model: 'vibe',
      at: 1796817600000 + n,
      counts: { inputTokens: n, outputTokens: 0, cachedInputTokens: n }
    })
  record(3)
  await u.drain()
  const start = await scanMistralVibeUsage([], [home])
  expect(start.processedFiles[0].cursor?.rowid).toBe(1)
  const file = vibeLedgerPath(profile, home)
  const backup = join(profile, 'snapshot.sqlite')
  await copyFile(file, backup)
  record(8)
  await u.drain()
  const appended = await scanMistralVibeUsage([], [home], undefined, start.processedFiles)
  expect(appended.processedFiles[0].cursor?.rowid).toBe(2)
  expect(appended.sessions[0]).toMatchObject({
    totalTokens: 8,
    totalCachedInputTokens: 8,
    eventCount: 1
  })
  await copyFile(backup, file)
  const restored = await scanMistralVibeUsage([], [home], undefined, appended.processedFiles)
  expect(restored.sessions).toEqual(start.sessions)
  const damaged = structuredClone(restored.processedFiles)
  damaged[0].sessions[0].totalTokens = 9001
  const repaired = await scanMistralVibeUsage([], [home], undefined, damaged)
  expect(repaired.sessions).toEqual(start.sessions)
  expect(repaired.ledgerChanged).toBe(true)
})
