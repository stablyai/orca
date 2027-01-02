import type * as FsPromises from 'node:fs/promises'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { constants, zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dshUsageProvider } from '../usage/dsh/dsh-usage-provider'
import { DshUsageStore } from '../usage/dsh/store'
import type { DshUsagePersistedFile } from './types'
import { getUsageTimeZoneKey } from '../usage/reporting/range-query/usage-calendar-range'
import { scanDshUsageFiles } from '../usage/dsh/rollup'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readdir: async (path: string, options: { withFileTypes: true }) => {
      if (basename(path) === 'denied') {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      }
      return fs.readdir(path, options)
    }
  }
})

let root: string
let sessions: string
const time = 1780000100000

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-dsh-usage-'))
  sessions = join(root, 'sessions')
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

function header(id: string) {
  return { type: 'session', version: 4, id, cwd: root, createdAt: time - 1000 }
}

function event(id?: string, at = time) {
  return {
    type: 'assistant/message',
    seq: 2,
    time: at,
    data: {
      message: {
        id,
        source: { provider: 'deepseek', model: 'flash' },
        content: 'private response'
      },
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 40,
        cacheWriteTokens: 5,
        totalTokens: 165
      }
    }
  }
}

function lines(...records: unknown[]): string {
  return `${records.map((r) => JSON.stringify(r)).join('\n')}\n`
}

function frame(...records: unknown[]): Buffer {
  return zstdCompressSync(Buffer.from(lines(...records)), {
    params: { [constants.ZSTD_c_checksumFlag]: 1 }
  })
}

async function log(
  id: string,
  content: string | Buffer,
  name = typeof content === 'string' ? 'session.v4.jsonl' : 'session.v4.jsonl.zstd'
) {
  const path = join(sessions, 'cwd', id, name)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

function scan(previous: DshUsagePersistedFile[] = []) {
  return scanDshUsageFiles([], previous, undefined, sessions)
}

it('reads every independent frame, keeps the complete prefix on a torn append and recovers exactly once', async () => {
  const path = await log(
    'a',
    Buffer.concat([frame(header('a')), frame(event('1')), frame(event('2'))])
  )
  const cold = await scan()
  expect(cold.dailyAggregates).toMatchObject([
    {
      eventCount: 2,
      inputTokens: 290,
      cachedInputTokens: 80,
      cacheCreationTokens: 10,
      outputTokens: 40,
      totalTokens: 330
    }
  ])
  expect(JSON.stringify(cold)).not.toContain('private response')
  const next = frame(event('3'))
  const cut = Math.floor(next.length / 2)
  await appendFile(path, next.subarray(0, cut))
  const torn = await scan(cold.processedFiles)
  expect(torn.sessions).toMatchObject([{ totalTokens: 330 }])
  await appendFile(path, next.subarray(cut))
  const repaired = await scan(torn.processedFiles)
  expect(repaired.sessions).toMatchObject([{ eventCount: 3, totalTokens: 495 }])
  expect((await scan(repaired.processedFiles)).sessions).toEqual(repaired.sessions)
})

it('ignores superseded generations, unknown formats, delegated sessions and unmetered messages', async () => {
  await log('a', lines(header('a'), event('old')), 'session.jsonl')
  await log('a', lines(header('a'), event('new'), { ...event('legacy'), data: { message: {} } }))
  await log('b', lines(header('b'), event('b')))
  await log('b', lines(header('b'), event('future')), 'session.v5.jsonl')
  await log('c', lines({ ...header('c'), version: 5 }, event('c')))
  await log('d', lines({ ...header('d'), origin: 'subagent' }, event('d')))
  await log('e', lines({ ...header('e'), delegationDepth: 1 }, event('e')))
  expect((await scan()).sessions).toMatchObject([
    { sessionId: 'a', eventCount: 1, totalTokens: 165 }
  ])
})

it('counts one copied prefix and both same-ms same-model same-token siblings, even after the parent disappears', async () => {
  const prefix = event('original', time - 500)
  const parent = await log('parent', lines(header('parent'), prefix))
  for (const id of ['a', 'b']) {
    await log(
      id,
      lines({ ...header(id), parentSession: 'parent', createdAt: time - 100 }, prefix, event(id))
    )
  }
  const cold = await scan()
  expect(cold.dailyAggregates).toMatchObject([{ eventCount: 3, totalTokens: 495 }])
  expect(cold.sessions.find((s) => s.sessionId === 'parent')?.totalTokens).toBe(165)
  await rm(parent)
  expect((await scan(cold.processedFiles)).dailyAggregates).toMatchObject([
    { eventCount: 3, totalTokens: 495 }
  ])
})

it('scopes legacy sequence numbers to their originating session at the fork boundary', async () => {
  for (const id of ['a', 'b']) {
    await log(
      id,
      lines(
        { ...header(id), parentSession: 'parent', createdAt: time },
        event(undefined, time - 500),
        event()
      )
    )
  }
  expect((await scan()).dailyAggregates).toMatchObject([{ eventCount: 3, totalTokens: 495 }])
})

it('counts a legacy ancestor once through nested forks and keeps independent same-ms events', async () => {
  const prefix = event(undefined, time - 800)
  const own = { ...event(), seq: 3 }
  const a = await log('a', lines(header('a'), prefix, own))
  await log('b', lines({ ...header('b'), parentSession: 'a', createdAt: time - 600 }, prefix, own))
  await log('c', lines({ ...header('c'), parentSession: 'b', createdAt: time }, prefix, own))
  const cold = await scan()
  expect(cold.dailyAggregates).toMatchObject([{ eventCount: 4, totalTokens: 660 }])
  expect(cold.sessions.map((s) => s.eventCount).sort()).toEqual([1, 1, 2])
  await rm(a)
  const warm = await scan(cold.processedFiles)
  expect(warm.dailyAggregates).toMatchObject([{ eventCount: 3, totalTokens: 495 }])
  expect(warm.sessions.map((s) => s.eventCount).sort()).toEqual([1, 2])
})

it('isolates unreadable buckets, session directories and corrupt files without losing the healthy copy', async () => {
  await mkdir(join(sessions, 'denied'), { recursive: true })
  await log('denied', lines(header('denied'), event('bad')))
  const corrupt = frame(event('broken'))
  corrupt[corrupt.length - 1] ^= 255
  await log('a', Buffer.concat([frame(header('a'), event('shared')), corrupt]))
  await log('b', lines(header('b'), event('shared')))
  const result = await scan()
  expect(result.sessions).toMatchObject([{ sessionId: 'b', totalTokens: 165 }])
  await expect(
    scanDshUsageFiles([], [], undefined, join(sessions, 'denied'))
  ).rejects.toMatchObject({ code: 'EACCES' })
})

function store() {
  return new DshUsageStore({
    userDataPath: root,
    signal: new AbortController().signal,
    readCatalog: async () => ({
      repoIds: ['repo'],
      worktreesByRepo: [['repo', [{ worktreeId: 'workspace', path: root, displayName: 'Project' }]]]
    }),
    claudeProfileDirs: async () => [],
    openCodeAccountDataDirs: async () => [],
    telemetry: { isEnabled: async () => false, capture: async () => false }
  })
}

function scanTestSessions() {
  vi.spyOn(dshUsageProvider, 'scan').mockImplementation(async (worktrees) => ({
    ...(await scanDshUsageFiles(worktrees, [], undefined, sessions)),
    timeZone: getUsageTimeZoneKey()
  }))
}

it('counts only sessions that used each model in the selected days and scope', async () => {
  scanTestSessions()
  vi.useFakeTimers({ toFake: ['Date'], now: time })
  const earlier = time - 10 * 86400000
  const pro = event('a-pro')
  pro.data.message.source.model = 'pro'
  await log('a', lines({ ...header('a'), createdAt: earlier }, event('a-flash', earlier), pro))
  await log('b', lines({ ...header('b'), cwd: undefined }, event('b-flash')))
  const usage = store()
  await usage.setEnabled(true)
  await usage.refresh()
  await usage.flush()
  const week = usage.getSnapshot('all', '7d')
  expect(week.modelBreakdown.find((row) => row.label === 'deepseek/flash')).toMatchObject({
    sessions: 1,
    events: 1
  })
  expect(week.modelBreakdown.find((row) => row.label === 'deepseek/pro')).toMatchObject({
    sessions: 1,
    events: 1
  })
  expect(usage.getSnapshot('orca', '7d').modelBreakdown).toMatchObject([
    { label: 'deepseek/pro', sessions: 1, events: 1 }
  ])
  const month = usage.getSnapshot('all', '30d')
  expect(month.modelBreakdown.find((row) => row.label === 'deepseek/flash')).toMatchObject({
    sessions: 2,
    events: 2
  })
  expect(month.projectBreakdown.find((row) => row.label === 'Project')).toMatchObject({
    sessions: 1,
    events: 2
  })
})

it('restricts worktree reports, preserves the scan timezone on toggle, and rebuilds stale or damaged caches', async () => {
  const path = join(root, 'orca-dsh-usage.json')
  await log('a', lines(header('a'), event('a')))
  await log('b', lines({ ...header('b'), cwd: undefined }, event('b')))
  scanTestSessions()
  const first = store()
  await first.refresh(true)
  expect(first.getScanState().lastScanCompletedAt).toBeNull()
  await first.setEnabled(true)
  await first.refresh()
  const scoped = first.getSnapshot('orca', 'all')
  expect(scoped.summary).toMatchObject({
    sessions: 1,
    events: 1,
    inputTokens: 145,
    cachedInputTokens: 40,
    cacheCreationTokens: 5,
    outputTokens: 20,
    totalTokens: 165,
    estimatedCostUsd: null
  })
  expect(scoped.summary).not.toHaveProperty('reasoningOutputTokens')
  expect(scoped.recentSessions).toMatchObject([
    { sessionId: 'a', cacheCreationTokens: 5, totalTokens: 165 }
  ])
  expect(scoped.modelBreakdown).toMatchObject([{ label: 'deepseek/flash', totalTokens: 165 }])
  expect(scoped.projectBreakdown).toMatchObject([{ label: 'Project', totalTokens: 165 }])
  expect(first.getSnapshot('all', 'all').summary.totalTokens).toBe(330)
  await first.flush()
  const report = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...report, timeZone: 'old-zone' }))
  const changed = store()
  await changed.setEnabled(false)
  await log('c', lines(header('c'), event('c')))
  await changed.refresh(true)
  expect(changed.getSnapshot('all', 'all').summary.totalTokens).toBe(330)
  await changed.setEnabled(true)
  await changed.flush()
  expect(JSON.parse(await readFile(path, 'utf8')).timeZone).toBe('old-zone')
  await changed.refresh()
  expect(changed.getSnapshot('all', 'all').summary.totalTokens).toBe(495)
  await changed.flush()
  expect(JSON.parse(await readFile(path, 'utf8')).timeZone).toBe(getUsageTimeZoneKey())
  for (const invalid of [{ timeZone: undefined }, { sessions: [null] }]) {
    await writeFile(path, JSON.stringify({ ...report, ...invalid }))
    const restored = store()
    expect((await restored.getSummary('all', 'all')).totalTokens).toBe(495)
    await restored.flush()
  }
  const cached = await scan()
  const damaged = cached.processedFiles.map((file) => ({
    ...file,
    events: [{ ...file.events[0], totalTokens: 999 }]
  }))
  expect((await scan(damaged)).dailyAggregates.map((row) => row.totalTokens).sort()).toEqual([
    165, 330
  ])
})
