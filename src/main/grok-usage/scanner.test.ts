import { appendFile, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadUsageSourceCache, writeUsageSourceCache } from '../usage/cache/usage-source-cache-file'
import { getUsageTimeZoneKey } from '../usage/reporting/range-query/usage-calendar-range'
import {
  filterUsageDaily,
  filterUsageSessions
} from '../usage/reporting/range-query/usage-scope-filters'
import { normalizeGrokUsagePersistedFiles } from './persisted-file-normalization'
import { scanGrokUsage } from '../usage/grok/grok-usage-rollup'
import { grokUsageProvider } from '../usage/grok/grok-usage-provider'
import {
  buildGrokUsageBreakdownRows,
  buildGrokUsageDailyPoints,
  buildGrokUsageSummary
} from '../usage/grok/snapshot-rollups'
import { GrokUsageStore } from '../usage/grok/store'
import type { GrokUsagePersistedFile } from './types'

// Permission bits do not reliably deny access on Windows or when running as root.
const denied = new Set<string>()
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  function check(path: unknown) {
    if (denied.has(String(path))) {
      throw Object.assign(new Error('Access denied'), { code: 'EACCES' })
    }
  }
  return {
    ...fs,
    async lstat(...args: Parameters<typeof fs.lstat>) {
      check(args[0])
      return fs.lstat(...args)
    },
    async readdir(...args: Parameters<typeof fs.readdir>) {
      check(args[0])
      return fs.readdir(...args)
    }
  }
})

let root: string
let dir: string
let updates: string
let sidecar: string
const timestamp = '2026-09-03T12:00:00'
const usage = {
  inputTokens: 100,
  outputTokens: 20,
  totalTokens: 120,
  cachedReadTokens: 40,
  cacheCreationTokens: 8,
  reasoningTokens: 5,
  modelUsage: { 'grok-a': { totalTokens: 120 } }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-grok-'))
  dir = join(root, 'sessions', 'bucket', 'one')
  await mkdir(dir, { recursive: true })
  updates = join(dir, 'updates.jsonl')
  sidecar = join(dir, 'usage.json')
})

afterEach(async () => {
  denied.clear()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

function row(update: object, meta: object = {}, at = timestamp) {
  return `${JSON.stringify({
    timestamp: at,
    params: { _meta: { eventId: 'reused', totalTokens: 999, ...meta }, update }
  })}\n`
}

function scan(previous: GrokUsagePersistedFile[] = []) {
  return scanGrokUsage(
    [{ repoId: 'r', worktreeId: 'wt', path: root, displayName: 'Workspace' }],
    previous,
    undefined,
    join(root, 'sessions')
  )
}

it('counts the final turn once across streamed snapshots, completion, replay and the session ledger', async () => {
  await writeFile(
    updates,
    row({ sessionUpdate: 'agent_message_chunk', content: 'private prompt' }, { promptId: 'p' }) +
      row({ sessionUpdate: 'usage_update', usage: { totalTokens: 10 } }) +
      row({ sessionUpdate: 'usage_update', usage: { totalTokens: 80 } }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'p', usage }) +
      row(
        { sessionUpdate: 'turn_completed', prompt_id: 'p', usage: { totalTokens: 10 } },
        { isReplay: true }
      )
  )
  await writeFile(sidecar, JSON.stringify({ session: usage, turns: [{ usage, timestamp }] }))
  const result = await scan()
  expect(result.sessions).toMatchObject([{ eventCount: 1, totalTokens: 120 }])
  expect(result.dailyAggregates).toMatchObject([
    {
      day: '2026-09-03',
      model: 'grok-a',
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 40,
      cacheCreationTokens: 8,
      reasoningOutputTokens: 5,
      totalTokens: 120
    }
  ])
  expect(JSON.stringify(result)).not.toContain('private prompt')
  expect((await scan(result.processedFiles)).sessions).toEqual(result.sessions)
})

it('closes an anonymous snapshot when turn_completed has no usage', async () => {
  await writeFile(
    updates,
    row({ sessionUpdate: 'usage_update', usage: { totalTokens: 10 } }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'a' }) +
      row({ sessionUpdate: 'usage_update', usage: { totalTokens: 20 } }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'b', usage: { totalTokens: 20 } })
  )
  const { processedFiles, sessions } = await scan()
  expect(processedFiles[0].turns.map((turn) => turn.totalTokens)).toEqual([10, 20])
  expect(sessions).toMatchObject([{ eventCount: 2, totalTokens: 30 }])
})

it('keeps the current anonymous turn when an earlier empty completion gets late usage', async () => {
  await writeFile(
    updates,
    row({ sessionUpdate: 'turn_completed', prompt_id: 'a' }) +
      row({ sessionUpdate: 'usage_update', usage: { totalTokens: 10 } }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'a', usage: { totalTokens: 7 } }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'b' })
  )
  const { processedFiles, sessions } = await scan()
  expect(processedFiles[0].turns.map((turn) => turn.totalTokens)).toEqual([7, 10])
  expect(sessions).toMatchObject([{ eventCount: 2, totalTokens: 17 }])
})

it.each([
  ['agent_message_chunk', [7]],
  ['turn_started', [5, 7]],
  ['user_message_chunk', [5, 7]]
] as const)(
  'handles the first prompt ID on %s after an anonymous update',
  async (kind, expected) => {
    await writeFile(
      updates,
      row({ sessionUpdate: 'usage_update', usage: { totalTokens: 5 } }) +
        row({ sessionUpdate: kind }, { promptId: 'a' }) +
        row({ sessionUpdate: 'turn_completed', prompt_id: 'a', usage: { totalTokens: 7 } })
    )
    const { processedFiles } = await scan()
    expect(processedFiles[0].turns.map((turn) => turn.totalTokens)).toEqual(expected)
  }
)

it('reads prompt-start model metadata from update._meta as a fallback', async () => {
  await writeFile(
    updates,
    row({
      sessionUpdate: 'user_message_chunk',
      _meta: { promptId: 'start', modelId: 'grok-start' }
    }) + row({ sessionUpdate: 'turn_completed', prompt_id: 'start', usage: { totalTokens: 12 } })
  )
  const { dailyAggregates } = await scan()
  expect(dailyAggregates).toMatchObject([{ model: 'grok-start', totalTokens: 12 }])
})

it('retains distinct turns sharing eventId and replaces late usage without losing the new model', async () => {
  await writeFile(
    updates,
    row({ sessionUpdate: 'model_changed', model_id: 'grok-a' }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'first', usage: { totalTokens: 9 } }) +
      row({ sessionUpdate: 'model_changed', model_id: 'grok-b' }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'next' }) +
      row({ sessionUpdate: 'turn_completed', prompt_id: 'first', usage: { totalTokens: 15 } }) +
      row(
        {
          sessionUpdate: 'turn_completed',
          usage: { inputTokens: 20, outputTokens: 3, reasoningTokens: 50 }
        },
        {},
        '2026-09-04T12:00:00'
      )
  )
  const { sessions, dailyAggregates } = await scan()
  expect(sessions).toMatchObject([{ eventCount: 2, totalTokens: 38, hasMixedModels: true }])
  expect(buildGrokUsageDailyPoints(dailyAggregates)).toMatchObject([
    { day: '2026-09-03', inputTokens: 0, outputTokens: 0, totalTokens: 15 },
    { day: '2026-09-04', totalTokens: 23, reasoningOutputTokens: 3 }
  ])
  expect(buildGrokUsageBreakdownRows('model', 'all', dailyAggregates, sessions)).toMatchObject([
    { key: 'grok-b', totalTokens: 23 },
    { key: 'grok-a', totalTokens: 15 }
  ])
})

it('repairs a broken tail after append, tolerates junk, and releases a deleted copy', async () => {
  const tail = row({ sessionUpdate: 'turn_completed', prompt_id: 'two', usage })
  const copy = join(root, 'sessions', 'copy', 'one')
  await mkdir(copy, { recursive: true })
  await writeFile(
    updates,
    `not json\n${row({ sessionUpdate: 'turn_completed', usage })}${tail.slice(0, -8)}`
  )
  await writeFile(join(copy, 'usage.json'), JSON.stringify({ session: usage }))
  const first = await scan()
  expect(first.sessions).toMatchObject([{ totalTokens: 120 }])
  await appendFile(updates, tail.slice(-8))
  const second = await scan(first.processedFiles)
  expect(second.sessions).toMatchObject([{ totalTokens: 240 }])
  await unlink(updates)
  expect((await scan(second.processedFiles)).sessions).toMatchObject([{ totalTokens: 120 }])
})

it('keeps the richer projection without adding equal stream and ledger totals', async () => {
  const totalOnly = { totalTokens: 120 }
  const detailed = { inputTokens: 100, outputTokens: 20, totalTokens: 120, model: 'grok-a' }
  await writeFile(updates, row({ sessionUpdate: 'turn_completed', usage: totalOnly }))
  await writeFile(
    sidecar,
    JSON.stringify({ session: totalOnly, turns: [{ timestamp, ...detailed }] })
  )
  const first = await scan()
  expect(first.sessions).toMatchObject([{ eventCount: 1, totalTokens: 120 }])
  expect(first.dailyAggregates).toMatchObject([detailed])

  await writeFile(updates, row({ sessionUpdate: 'turn_completed', usage }))
  const second = await scan(first.processedFiles)
  expect(second.dailyAggregates).toMatchObject([
    { ...detailed, cachedInputTokens: 40, cacheCreationTokens: 8, reasoningOutputTokens: 5 }
  ])
})

it('prefers a complete ledger over partial updates and never invents input from a legacy session total', async () => {
  await writeFile(updates, row({ usage }))
  await writeFile(
    sidecar,
    JSON.stringify({
      session: { totalTokens: 150 },
      turns: { first: { timestamp, ...usage }, second: { timestamp, totalTokens: 30 } }
    })
  )
  const first = await scan()
  expect(first.sessions).toMatchObject([{ eventCount: 2, totalInputTokens: 100, totalTokens: 150 }])
  await unlink(updates)
  await writeFile(sidecar, JSON.stringify({ session: { timestamp, totalTokens: 50 } }))
  expect((await scan(first.processedFiles)).dailyAggregates).toMatchObject([
    { totalTokens: 50, inputTokens: 0, outputTokens: 0 }
  ])
})

it('deduplicates a ledger-only turn by id and uses its own time and model, not the file date', async () => {
  await writeFile(
    sidecar,
    JSON.stringify({
      turns: [
        { turnId: 'a', startedAt: timestamp, totalTokens: 7 },
        { turnId: 'a', endedAt: timestamp, primaryModelId: 'grok-a', totalTokens: 45 },
        { turnId: 'b', endedAt: '2026-09-04T12:00:00', primaryModelId: 'grok-b', totalTokens: 70 }
      ]
    })
  )
  const result = await scan()
  expect(result.dailyAggregates).toMatchObject([
    { day: '2026-09-03', model: 'grok-a', totalTokens: 45 },
    { day: '2026-09-04', model: 'grok-b', totalTokens: 70 }
  ])
})

it('reattributes a warm session on cwd changes and keeps unscoped sessions out of workspace totals', async () => {
  await writeFile(updates, row({ usage }))
  const first = await scan()
  expect(filterUsageSessions(first.sessions, 'orca', 'all')).toEqual([])
  await writeFile(
    join(dir, 'summary.json'),
    JSON.stringify({ info: { cwd: join(root, 'project') } })
  )
  const other = join(root, 'sessions', 'outside', 'other')
  await mkdir(other, { recursive: true })
  await writeFile(
    join(other, 'usage.json'),
    JSON.stringify({ turns: [{ timestamp, totalTokens: 42 }] })
  )
  const result = await scan(first.processedFiles)
  const daily = filterUsageDaily(result.dailyAggregates, 'orca', 'all')
  const sessions = filterUsageSessions(result.sessions, 'orca', 'all')
  expect(buildGrokUsageSummary('orca', 'all', daily, sessions)).toMatchObject({
    sessions: 1,
    events: 1,
    totalTokens: 120,
    topProject: 'Workspace',
    cacheCreationTokens: 8
  })
  expect(
    buildGrokUsageSummary('all', 'all', result.dailyAggregates, result.sessions)
  ).toMatchObject({
    sessions: 2,
    totalTokens: 162
  })
})

it('rebuilds corrupt, unzoned and stale-zone sidecars even when all log file stats match', async () => {
  await writeFile(updates, row({ usage }))
  const { processedFiles } = await scan()
  const ref = {
    path: join(root, 'sources.json'),
    schemaVersion: grokUsageProvider.schemaVersion,
    worktreeFingerprint: '[]'
  }
  const reload = async () => {
    const previous = await loadUsageSourceCache<GrokUsagePersistedFile>(
      { ...ref, timeZone: getUsageTimeZoneKey() },
      'batched'
    )
    return (await scan(normalizeGrokUsagePersistedFiles(previous.sources))).sessions
  }
  const stale = [{ ...processedFiles[0], turns: [] }]
  await writeUsageSourceCache({ ...ref, schemaVersion: 2, timeZone: getUsageTimeZoneKey() }, stale)
  expect(await reload()).toMatchObject([{ totalTokens: 120 }])
  await writeUsageSourceCache(ref, stale)
  expect(await reload()).toMatchObject([{ totalTokens: 120 }])
  await writeUsageSourceCache({ ...ref, timeZone: 'old' }, stale)
  expect(await reload()).toMatchObject([{ totalTokens: 120 }])
  await writeUsageSourceCache({ ...ref, timeZone: getUsageTimeZoneKey() }, [
    { ...stale[0], turns: [null] }
  ])
  expect(await reload()).toMatchObject([{ totalTokens: 120 }])
  await writeFile(ref.path, '{"broken"')
  expect(await reload()).toMatchObject([{ totalTokens: 120 }])
})

it.each(['session', 'bucket'])('isolates a denied %s on cold and warm scans', async (kind) => {
  const bucket = join(root, 'sessions', 'blocked')
  const other = join(bucket, 'two')
  await mkdir(other, { recursive: true })
  const otherLog = join(other, 'updates.jsonl')
  await writeFile(otherLog, row({ usage: { totalTokens: 99 } }))
  await writeFile(updates, row({ usage }))
  denied.add(kind === 'bucket' ? bucket : otherLog)
  const cold = await scan()
  expect(cold.sessions).toMatchObject([{ totalTokens: 120 }])
  const warm = await scan(cold.processedFiles)
  expect(warm.sessions).toEqual(cold.sessions)
  await unlink(updates)
  await expect(scan(warm.processedFiles)).rejects.toThrow(
    /^Could not read Grok usage \(EACCES\)\.$/
  )
})

it('distinguishes an absent root from an unreadable one without exposing the path', async () => {
  const missing = join(root, 'private-root')
  expect((await scanGrokUsage([], [], undefined, missing)).sessions).toEqual([])
  await writeFile(missing, 'private')
  await expect(scanGrokUsage([], [], undefined, missing)).rejects.toThrow(
    /^Could not list Grok sessions \(ENOTDIR\)\.$/
  )
})

function storeHost() {
  return {
    userDataPath: root,
    signal: new AbortController().signal,
    readCatalog: async () => ({ repoIds: [], worktreesByRepo: [] }),
    claudeProfileDirs: async () => [],
    openCodeAccountDataDirs: async () => [],
    telemetry: { isEnabled: async () => false, capture: async () => false }
  }
}

it('keeps the scan time zone when saving settings and rebuilds local days on restart', async () => {
  vi.stubEnv('TZ', 'UTC')
  await writeFile(updates, row({ usage }, {}, '2026-09-03T00:30:00Z'))
  vi.spyOn(grokUsageProvider, 'scan').mockImplementation(async () => ({
    ...(await scan()),
    timeZone: getUsageTimeZoneKey()
  }))
  const store = new GrokUsageStore(storeHost())
  await store.setEnabled(true)
  await store.refresh()
  await store.flush()
  const cached = new GrokUsageStore(storeHost())
  await cached.whenLoaded()
  expect(cached.getSnapshot('all', 'all').daily).toMatchObject([{ day: '2026-09-03' }])
  vi.stubEnv('TZ', 'America/Los_Angeles')
  await cached.setEnabled(false)
  await cached.flush()

  const restored = new GrokUsageStore(storeHost())
  await restored.whenLoaded()
  expect(restored.getSnapshot('all', 'all').daily).toEqual([])
  await restored.setEnabled(true)
  expect(await restored.getDaily('all', 'all')).toMatchObject([
    { day: '2026-09-02', totalTokens: 120 }
  ])
  await restored.flush()
})

it('keeps a disabled store disabled after restart even on force refresh', async () => {
  const host = {
    ...storeHost(),
    async readCatalog(): Promise<never> {
      throw new Error('disabled tracking must not open the catalog')
    }
  }
  const store = new GrokUsageStore(host)
  await store.setEnabled(true)
  await store.setEnabled(false)
  await store.flush()
  const restored = new GrokUsageStore(host)
  expect(await restored.refresh(true)).toMatchObject({
    enabled: false,
    lastScanStartedAt: null,
    lastScanCompletedAt: null,
    lastScanError: null
  })
})
