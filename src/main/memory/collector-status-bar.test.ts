import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment, type AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { ProcIndex } from './process-index'
import type * as WorkspaceMemorySeries from './workspace-memory-series'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'

const host = vi.hoisted(() => {
  const state: {
    index: ProcIndex | null
    gate: Promise<void> | null
    // Runs inside a no-record sweep right after its history decision.
    afterNoRecordDecision: (() => void) | null
  } = { index: null, gate: null, afterNoRecordDecision: null }
  return state
})

vi.mock('./workspace-memory-series', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceMemorySeries>()
  return {
    ...actual,
    recordWorkspaceMemorySeries: (
      ...args: Parameters<typeof actual.recordWorkspaceMemorySeries>
    ) => {
      if (args[4] === false) {
        const hook = host.afterNoRecordDecision
        host.afterNoRecordDecision = null
        hook?.()
      }
      return actual.recordWorkspaceMemorySeries(...args)
    }
  }
})

vi.mock('./host-process-index', () => ({
  enumerateHostProcesses: async () => {
    await host.gate
    return host.index
  }
}))
vi.mock('./host-memory', () => ({
  collectHostMemory: async () => ({
    totalMemory: 0,
    freeMemory: 0,
    availableMemory: 0,
    availableMemorySource: 'free-memory',
    usedMemory: 0,
    memoryUsagePercent: 0,
    cpuCoreCount: 1,
    loadAverage1m: 0
  }),
  fallbackHostMemory: () => ({
    totalMemory: 0,
    freeMemory: 0,
    availableMemory: 0,
    availableMemorySource: 'free-memory',
    usedMemory: 0,
    memoryUsagePercent: 0,
    cpuCoreCount: 1,
    loadAverage1m: 0
  })
}))

const { collectSharedSnapshot } = await import('./collector')
const { setKnownLocalDaemonPidReader, setLocalDaemonPidReader } = await import('./local-daemon-pid')

const MB = 1024 * 1024
const SWEPT_AT = Date.UTC(2026, 10, 30, 12)
const store = { getRepo: () => undefined, getWorktreeMeta: () => undefined }
const DAEMON = 50

/** The daemon as the collector reads it: the pid file, and the authenticated generation. */
function daemon(pidFile: number | null, authenticated: () => number | null): void {
  setLocalDaemonPidReader(() => pidFile)
  setKnownLocalDaemonPidReader(authenticated)
}

function indexOf(rows: { pid: number; memory: number; memoryApproximate?: true }[]): ProcIndex {
  return {
    byPid: new Map(rows.map((row) => [row.pid, { ppid: 1, cpu: 0, ...row }])),
    childrenOf: new Map(),
    hasPrivateMemory: false,
    memoryMetric: 'footprint'
  }
}

beforeEach(() => {
  const environment: AppEnvironment = {
    getPath: () => '/tmp',
    getAppPath: () => '/app',
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => [
      { pid: 10, type: 'Browser', memory: { workingSetSize: 900 * 1024 } },
      { pid: 20, type: 'Tab', memory: { workingSetSize: 900 * 1024 } }
    ],
    getBrowserRendererPids: () => new Set()
  }
  setAppEnvironment(environment)
  host.gate = null
  daemon(DAEMON, () => DAEMON)
  // Only Date is faked: the sweep's own time is fixed, its awaits run as usual.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(SWEPT_AT)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('snapshot provenance (P2-3)', () => {
  it('a complete sweep says so, and carries the age of a reused footprint sample', async () => {
    const index = indexOf([
      { pid: 10, memory: 300 * MB },
      { pid: 20, memory: 400 * MB },
      { pid: DAEMON, memory: 100 * MB }
    ])
    index.footprintsSampledAt = SWEPT_AT - 8_000
    host.index = index
    const snapshot = await collectSharedSnapshot(store)
    expect(snapshot.app.memory).toBe(800 * MB)
    expect(snapshot.app.complete).toBe(true)
    expect(snapshot.app.sampledAt).toBe(index.footprintsSampledAt)
  })

  it('a missing row or an RSS stand-in for a footprint makes the sweep incomplete', async () => {
    host.index = indexOf([{ pid: 10, memory: 300 * MB }])
    expect((await collectSharedSnapshot(store)).app.complete).toBe(false)
    host.index = indexOf([
      { pid: 10, memory: 300 * MB },
      { pid: 20, memory: 400 * MB, memoryApproximate: true }
    ])
    expect((await collectSharedSnapshot(store)).app.complete).toBe(false)
  })
})

describe('daemon identity through the collector (C1-04)', () => {
  const rows = [
    { pid: 10, memory: 300 * MB },
    { pid: 20, memory: 400 * MB },
    { pid: DAEMON, memory: 100 * MB }
  ]

  it('is complete only when the pid file and the authenticated daemon agree for the whole sweep', async () => {
    host.index = indexOf(rows)
    expect((await collectSharedSnapshot(store)).app.complete).toBe(true)
  })

  it.each([
    ['unreadable or missing pid file, daemon authenticated', null, () => DAEMON],
    ['absent: no pid file, no authenticated daemon (no source proves absence)', null, () => null],
    ['pre-init or degraded: pid file, no authenticated daemon', DAEMON, () => null]
  ] as const)('%s: incomplete', async (_case, pidFile, authenticated) => {
    daemon(pidFile, authenticated)
    host.index = indexOf(rows)
    expect((await collectSharedSnapshot(store)).app.complete).toBe(false)
  })

  it('a pid file that changes while the sweep runs: incomplete', async () => {
    let pidFile = DAEMON
    setLocalDaemonPidReader(() => pidFile)
    setKnownLocalDaemonPidReader(() => DAEMON)
    host.index = indexOf(rows)
    let release: () => void = () => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    const sweep = collectSharedSnapshot(store)
    pidFile = DAEMON + 1
    release()
    expect((await sweep).app.complete).toBe(false)
  })

  it('a daemon that changes while the sweep runs: incomplete', async () => {
    let authenticated = DAEMON
    daemon(DAEMON, () => authenticated)
    host.index = indexOf(rows)
    let release: () => void = () => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    const sweep = collectSharedSnapshot(store)
    authenticated = DAEMON + 1
    release()
    expect((await sweep).app.complete).toBe(false)
  })
})

describe('history (P2-4)', () => {
  it('a status bar sweep adds no history point; a recording caller that joins it does', async () => {
    host.index = indexOf([
      { pid: 10, memory: 300 * MB },
      { pid: 20, memory: 400 * MB }
    ])
    const before = (await collectSharedSnapshot(store)).app.history.length
    const badgeOnly = await collectSharedSnapshot(store, false)
    expect(badgeOnly.app.history.length).toBe(before)

    let release: () => void = () => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    const badge = collectSharedSnapshot(store, false)
    const panel = collectSharedSnapshot(store, true)
    release()
    const [fromBadge, fromPanel] = await Promise.all([badge, panel])
    expect(fromPanel).toBe(fromBadge)
    expect(fromPanel.app.history.length).toBe(before + 1)
  })

  it('a recording caller arriving after the no-record decision gets its own sweep: one real point', async () => {
    host.index = indexOf([
      { pid: 10, memory: 300 * MB },
      { pid: 20, memory: 400 * MB }
    ])
    const before = (await collectSharedSnapshot(store)).app.history.length
    const joined: { late: Promise<MemorySnapshot> | null } = { late: null }
    host.afterNoRecordDecision = () => {
      joined.late = collectSharedSnapshot(store, true)
    }
    const badge = await collectSharedSnapshot(store, false)
    expect(badge.app.history.length).toBe(before)
    if (!joined.late) {
      throw new Error('the recording caller never joined')
    }
    const panel = await joined.late
    expect(panel).not.toBe(badge)
    expect(panel.app.history.length).toBe(before + 1)
  })
})
