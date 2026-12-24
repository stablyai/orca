import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'
import type * as PausedProcessTrees from './paused-process-trees'

const table = vi.hoisted(() => ({ read: async (): Promise<unknown> => ({ rows: [] }) }))
vi.mock('../../pty/process-retirement/pty-descendant-fresh-table', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readFreshProcessTable: () => table.read(),
  readFreshUtcProcessTable: () => table.read()
}))

const recordWrites = vi.hoisted((): { latest: Promise<unknown> } => ({ latest: Promise.resolve() }))
vi.mock('./paused-process-trees', async (importOriginal) => {
  const trees = await importOriginal<typeof PausedProcessTrees>()
  return {
    ...trees,
    writePausedTree: (...args: Parameters<typeof trees.writePausedTree>) => {
      const write = trees.writePausedTree(...args)
      recordWrites.latest = write.catch(() => {})
      return write
    }
  }
})

import { DaemonAutomaticWorkGuard } from './daemon-automatic-work-guard'
import { listPausedProcessTrees, settlePausedProcessTree } from './paused-process-trees'

type FakeProcess = { ppid: number; startedAtMs: number; stopped: boolean }

const START_MS = Date.parse('2026-12-14T01:33:00.000Z')
// Fake pids sit above any an OS assigns, so none can name a real process or this one.
const AGENT_SHELL = 10_000_100
const AGENT = 10_000_200
const DEV_SERVER_WRAPPER = 10_000_300
const LEAKER = 10_000_400
const BUILD_SHELL = 10_000_500
const BUILD = 10_000_600
const SUSPENDED_BY_USER = 10_000_700

/** An in-memory host whose leaking processes fork until stopped, even while being signalled. */
class FakeHost {
  readonly processes = new Map<number, FakeProcess>()
  /** Children forked per second, by parent pid. */
  readonly leaks = new Map([[LEAKER, 60]])
  leakUntilMs = Infinity
  /** Stopped children a parent's death woke, as the kernel does for an orphaned group. */
  wokenOrphans = 0
  private nextPid = 10_001_000
  private lastForkMs = START_MS

  add(pid: number, ppid: number, startedAtMs = START_MS - 60_000): void {
    this.processes.set(pid, { ppid, startedAtMs, stopped: false })
  }

  fork(ppid: number, count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.add(this.nextPid++, ppid, Date.now())
    }
  }

  runUntilNow(): void {
    const elapsedMs = Math.max(0, Math.min(Date.now(), this.leakUntilMs) - this.lastForkMs)
    this.lastForkMs = Date.now()
    for (const [pid, perSecond] of this.leaks) {
      if (this.processes.get(pid)?.stopped === false) {
        this.fork(pid, Math.floor((elapsedMs * perSecond) / 1_000))
      }
    }
  }

  signal(pid: number, signal?: string | number): void {
    const target = this.processes.get(pid)
    if (!target) {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    }
    if (signal === 'SIGSTOP') {
      if (this.leaks.has(pid) && !target.stopped) {
        this.fork(pid, 5)
      }
      target.stopped = true
    } else if (signal === 'SIGCONT') {
      target.stopped = false
    } else if (signal === 'SIGKILL') {
      this.processes.delete(pid)
      for (const child of this.childrenOf(pid)) {
        const orphan = this.processes.get(child)!
        this.wokenOrphans += orphan.stopped ? 1 : 0
        Object.assign(orphan, { ppid: 1, stopped: false })
      }
    }
  }

  rows(): ProcessTableRow[] {
    return [...this.processes].map(([pid, row]) => ({
      pid,
      ppid: row.ppid,
      pgid: pid,
      startedAt: new Date(row.startedAtMs).toUTCString().replace(' GMT', ''),
      ...(row.stopped ? { stopped: true as const } : {})
    }))
  }

  stoppedPids(): number[] {
    return [...this.processes].filter(([, row]) => row.stopped).map(([pid]) => pid)
  }

  childrenOf(ppid: number): number[] {
    return [...this.processes].filter(([, row]) => row.ppid === ppid).map(([pid]) => pid)
  }
}

const originalPlatform = process.platform
let host: FakeHost
let runtimeDir: string
let guard: DaemonAutomaticWorkGuard | null = null

function startGuard(mode: 'observe' | 'enforce' = 'enforce', restoring = false): void {
  guard = new DaemonAutomaticWorkGuard({
    markerPath: join(runtimeDir, 'daemon-v75.automatic-work-run.json'),
    mode,
    log: { log: () => {} },
    listSessions: () => [
      { sessionId: 'agent-terminal', pid: AGENT_SHELL },
      { sessionId: 'build-terminal', pid: BUILD_SHELL }
    ],
    ownsEndpoint: () => true
  })
  // Restores starting now make the monitor sample every 5 seconds instead of every 30.
  vi.spyOn(guard.gate, 'hasRecentAutomaticWork').mockReturnValue(restoring)
  guard.start()
}

/** Fake time waits for real disk writes, or it would run past a sweep still recording. */
async function runFor(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second += 1) {
    await vi.advanceTimersByTimeAsync(1_000)
    await recordWrites.latest
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: START_MS })
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  runtimeDir = mkdtempSync(join(tmpdir(), 'orca-runaway-'))
  host = new FakeHost()
  host.add(process.pid, 1)
  host.add(AGENT_SHELL, process.pid)
  host.add(AGENT, AGENT_SHELL)
  host.add(DEV_SERVER_WRAPPER, AGENT)
  host.add(LEAKER, DEV_SERVER_WRAPPER)
  host.add(BUILD_SHELL, process.pid)
  host.add(BUILD, BUILD_SHELL)
  host.fork(BUILD, 50)
  table.read = async () => {
    host.runUntilNow()
    return { rows: host.rows(), capturedAtMs: Date.now() }
  }
  // Never let a fake pid reach a real process.
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    host.signal(pid, signal)
    return true
  })
})

afterEach(() => {
  guard?.stop()
  guard = null
  vi.restoreAllMocks()
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  rmSync(runtimeDir, { recursive: true, force: true })
})

it('stops every process of a tree that keeps forking, and nothing above or beside it', async () => {
  startGuard()
  await runFor(120)

  const stopped = new Set(host.stoppedPids())
  expect(stopped.has(LEAKER)).toBe(true)
  expect(host.childrenOf(LEAKER).every((pid) => stopped.has(pid))).toBe(true)
  for (const pid of [AGENT_SHELL, AGENT, DEV_SERVER_WRAPPER, BUILD_SHELL, BUILD]) {
    expect(stopped.has(pid)).toBe(false)
  }
  const size = host.processes.size
  await runFor(60)
  expect(host.processes.size).toBe(size)
})

it('pauses nothing for a burst that trips the breaker but stays under 1,000 processes', async () => {
  host.leaks.set(LEAKER, 45)
  host.leakUntilMs = START_MS + 20_000
  startGuard('enforce', true)
  await runFor(120)

  expect(guard?.status().mode).toMatchObject({ kind: 'paused', reason: 'pressure' })
  expect(host.stoppedPids()).toEqual([])
})

it('pauses nothing when only the host total trips', async () => {
  host.leaks.set(LEAKER, 25).set(BUILD, 25)
  startGuard()
  await runFor(120)

  expect(guard?.status().mode).toMatchObject({ kind: 'paused', reason: 'pressure' })
  expect(host.stoppedPids()).toEqual([])
})

it('pauses nothing on an observe-only host', async () => {
  startGuard('observe', true)
  await runFor(120)

  expect(host.processes.size).toBeGreaterThan(5_000)
  expect(host.stoppedPids()).toEqual([])
})

it('pauses nothing it cannot record', async () => {
  writeFileSync(join(runtimeDir, 'paused-process-trees'), '')
  startGuard()
  await runFor(120)

  expect(host.stoppedPids()).toEqual([])
})

/** Pauses the storm, then gives one recorded pid to an unrelated stopped process. */
async function pauseThenReusePid(): Promise<{ id: string; reusedPid: number }> {
  host.add(SUSPENDED_BY_USER, LEAKER)
  host.processes.get(SUSPENDED_BY_USER)!.stopped = true
  startGuard()
  await runFor(120)
  // The app settles from the record alone, so the daemon that paused the tree may be gone.
  guard?.stop()
  const [tree, ...others] = await listPausedProcessTrees(runtimeDir)
  expect(others).toEqual([])
  expect(tree).toMatchObject({
    sessionId: 'agent-terminal',
    processCount: host.stoppedPids().length - 1
  })
  const reusedPid = host.childrenOf(LEAKER).find((pid) => pid !== SUSPENDED_BY_USER)!
  host.processes.set(reusedPid, { ppid: 1, startedAtMs: Date.now(), stopped: true })
  return { id: tree.id, reusedPid }
}

it('resumes only the processes it stopped, never a reused pid', async () => {
  const { id, reusedPid } = await pauseThenReusePid()

  expect(await settlePausedProcessTree(runtimeDir, id, 'resume')).toBe('settled')
  expect(host.stoppedPids().sort((a, b) => a - b)).toEqual([SUSPENDED_BY_USER, reusedPid])
  expect(await listPausedProcessTrees(runtimeDir)).toEqual([])
})

it('kills the whole subtree without waking it, never a reused pid', async () => {
  const { id, reusedPid } = await pauseThenReusePid()
  const settled = settlePausedProcessTree(runtimeDir, id, 'kill')
  await vi.advanceTimersByTimeAsync(5_000)

  expect(await settled).toBe('settled')
  expect(host.wokenOrphans).toBe(0)
  expect(host.processes.has(LEAKER)).toBe(false)
  expect(host.childrenOf(LEAKER)).toEqual([])
  for (const pid of [AGENT_SHELL, AGENT, DEV_SERVER_WRAPPER, BUILD, reusedPid]) {
    expect(host.processes.has(pid)).toBe(true)
  }
  expect(await listPausedProcessTrees(runtimeDir)).toEqual([])
})
