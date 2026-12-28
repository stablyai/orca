import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Keep debounce writes asynchronous and flush synchronous; parked writes before temp creation or at rename must never overwrite the newer flush or leak temp files.

let userDataDir: string
const statsPath = (): string => join(userDataDir, 'orca-stats.json')

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir }
}))

// Hold async temp writes while exercising synchronous shutdown flush.
const gate = vi.hoisted(() => ({
  blocked: false,
  blockRename: false,
  waiters: [] as (() => void)[],
  renameWaiters: [] as (() => void)[],
  writeFileCalls: 0,
  renameCalls: 0,
  failNextWrite: false,
  failNextRenameEnoent: false
}))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises')
  const writeFile = (async (...args: Parameters<typeof actual.writeFile>) => {
    gate.writeFileCalls += 1
    if (gate.blocked) {
      await new Promise<void>((resolve) => gate.waiters.push(resolve))
    }
    if (gate.failNextWrite) {
      gate.failNextWrite = false
      throw new Error('transient write failure')
    }
    return actual.writeFile(...args)
  }) as typeof actual.writeFile
  const rename = (async (...args: Parameters<typeof actual.rename>) => {
    gate.renameCalls += 1
    if (gate.failNextRenameEnoent) {
      gate.failNextRenameEnoent = false
      throw Object.assign(new Error('missing temp'), { code: 'ENOENT' })
    }
    if (gate.blockRename) {
      await new Promise<void>((resolve) => gate.renameWaiters.push(resolve))
    }
    return actual.rename(...args)
  }) as typeof actual.rename
  return { ...actual, writeFile, rename }
})

async function importCollector() {
  return import('./collector')
}

describe('StatsCollector async debounced save', () => {
  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-stats-test-'))
    gate.blocked = false
    gate.blockRename = false
    gate.waiters = []
    gate.renameWaiters = []
    gate.writeFileCalls = 0
    gate.renameCalls = 0
    gate.failNextWrite = false
    gate.failNextRenameEnoent = false
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
    vi.useRealTimers()
  })

  it('retries a queued final snapshot after the active write fails', async () => {
    const { StatsCollector, initStatsPath } = await importCollector()
    initStatsPath(userDataDir)
    const collector = new StatsCollector()
    const internals = collector as unknown as { enqueueWrite(): Promise<void> }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    collector.onAgentStart('pty-final', 1_000)
    gate.blocked = true
    void internals.enqueueWrite()
    await vi.waitFor(() => expect(gate.writeFileCalls).toBe(1))
    const finalWrite = collector.flushAsync()

    gate.failNextWrite = true
    gate.blocked = false
    gate.waiters.splice(0).forEach((resolve) => resolve())
    await finalWrite
    errors.mockRestore()

    expect(gate.writeFileCalls).toBe(2)
    expect(JSON.parse(readFileSync(statsPath(), 'utf-8')).aggregates.totalAgentsSpawned).toBe(1)
  })

  it('an in-flight async write is vetoed by a shutdown flush (no data-loss clobber)', async () => {
    const { StatsCollector, initStatsPath } = await importCollector()
    initStatsPath(userDataDir)
    const collector = new StatsCollector()
    // Drive writers directly to make this race deterministic.
    const internals = collector as unknown as { enqueueWrite: () => Promise<void> }

    collector.onAgentStart('pty-a', 1_000)
    collector.onAgentStart('pty-b', 1_000)

    // Park at writeFile; await observation rather than fixed ticks because mkdir precedes it.
    gate.blocked = true
    const inflight = internals.enqueueWrite()
    await vi.waitFor(() => expect(gate.writeFileCalls).toBeGreaterThan(0))

    // Flush the newer completed-session generation while async write remains parked.
    collector.onAgentStop('pty-a', 5_000)
    collector.onAgentStop('pty-b', 5_000)
    collector.flush()
    expect(JSON.parse(readFileSync(statsPath(), 'utf-8')).aggregates.totalAgentTimeMs).toBe(8_000)

    // Release the old write; its generation must be vetoed without leaked temp files.
    gate.blocked = false
    gate.waiters.splice(0).forEach((resolve) => resolve())
    await inflight

    expect(JSON.parse(readFileSync(statsPath(), 'utf-8')).aggregates.totalAgentTimeMs).toBe(8_000)
    expect(readdirSync(userDataDir).filter((f) => f.endsWith('.tmp'))).toHaveLength(0)
  })

  it('recovers cleanly from malformed aggregate fields in orca-stats.json', async () => {
    writeFileSync(
      statsPath(),
      JSON.stringify({
        schemaVersion: 'bad',
        events: null,
        aggregates: {
          totalAgentsSpawned: 'bad',
          totalPRsCreated: 2,
          totalAgentTimeMs: null,
          countedPRs: null,
          firstEventAt: 'bad'
        }
      }),
      'utf-8'
    )
    const { StatsCollector, initStatsPath } = await importCollector()
    initStatsPath(userDataDir)
    const collector = new StatsCollector()

    expect(collector.hasCountedPR('https://github.com/stablyai/orca/pull/1')).toBe(false)
    collector.record({
      type: 'pr_created',
      at: 5_000,
      meta: { prUrl: 'https://github.com/stablyai/orca/pull/1' }
    })
    expect(collector.hasCountedPR('https://github.com/stablyai/orca/pull/1')).toBe(true)
    expect(collector.getSummary()).toEqual({
      totalAgentsSpawned: 0,
      totalPRsCreated: 3,
      totalAgentTimeMs: 0,
      firstEventAt: 5_000
    })
  })
})
