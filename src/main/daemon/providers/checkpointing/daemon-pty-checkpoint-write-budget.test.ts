import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fsPromises, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

const TICK_MS = 5_000
// Mirrors the daemon's pending-output cap: an undrained queue drops records and reports overflow.
const DAEMON_PENDING_CAP_BYTES = 2 * 1024 * 1024
const SNAPSHOT_BYTES = 200 * 1024

type CheckpointInternals = {
  client: { request: (method: string, params?: unknown) => Promise<unknown> }
  historyManager: HistoryManager
  writeSessionCheckpoint: (
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ) => Promise<'done' | 'deferred'>
}

function snapshot(): TerminalSnapshot {
  return {
    snapshotAnsi: 'x'.repeat(SNAPSHOT_BYTES),
    scrollbackAnsi: '',
    rehydrateSequences: '',
    cwd: '/tmp',
    modes: {
      bracketedPaste: false,
      mouseTracking: false,
      applicationCursor: false,
      alternateScreen: false
    },
    cols: 80,
    rows: 24,
    scrollbackLines: 0
  }
}

/** Fake daemon whose PTY emits `bytesPerTick` every pass, like a TUI repainting nonstop. */
function fakeDaemon() {
  let pending: PendingOutputRecord[] = []
  let pendingBytes = 0
  let overflowed = false
  let seq = 0
  return {
    emit(bytes: number): void {
      if (overflowed || pendingBytes + bytes > DAEMON_PENDING_CAP_BYTES) {
        overflowed = true
        pending = []
        pendingBytes = 0
        return
      }
      pending.push({ kind: 'output', data: 'r'.repeat(bytes) })
      pendingBytes += bytes
    },
    async request(method: string, params?: unknown): Promise<unknown> {
      if (method === 'getCwd') {
        return { cwd: null }
      }
      if (method !== 'takePendingOutput') {
        throw new Error(`unexpected request ${method}`)
      }
      const includeSnapshot = (params as { includeSnapshot?: boolean }).includeSnapshot === true
      const result = {
        records: pending,
        seq: ++seq,
        overflowed,
        snapshot: includeSnapshot ? snapshot() : null
      }
      pending = []
      pendingBytes = 0
      overflowed = false
      return result
    }
  }
}

describe('terminal history disk writes under continuous output', () => {
  let dir: string
  let adapter: DaemonPtyAdapter
  let written: Map<string, number>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'history-write-budget-')))
    adapter = new DaemonPtyAdapter({
      socketPath: '/unused',
      tokenPath: '/unused',
      historyPath: dir
    })
    written = new Map()
    const count =
      (original: (...args: never[]) => Promise<void>) =>
      (path: unknown, data: unknown, ...rest: unknown[]): Promise<void> => {
        if (typeof path === 'string' && path.startsWith(dir)) {
          const name = path.endsWith('.tmp') ? 'checkpoint' : 'log'
          const size = typeof data === 'string' ? Buffer.byteLength(data) : (data as Buffer).length
          written.set(name, (written.get(name) ?? 0) + size)
        }
        return (original as (...args: unknown[]) => Promise<void>)(path, data, ...rest)
      }
    // Bind the real functions before spying; the spy replaces the property they are read from.
    const appendFile = count(fsPromises.appendFile)
    const writeFile = count(fsPromises.writeFile)
    vi.spyOn(fsPromises, 'appendFile').mockImplementation(appendFile)
    vi.spyOn(fsPromises, 'writeFile').mockImplementation(writeFile)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    adapter.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  async function run(bytesPerTick: number, minutes: number) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reaches the adapter's protected checkpoint path and history manager.
    const internals = adapter as unknown as CheckpointInternals
    const daemon = fakeDaemon()
    internals.client.request = (method, params) => daemon.request(method, params)
    await internals.historyManager.openSession('tui', { cwd: '/tmp', cols: 80, rows: 24 })
    written.clear()
    const checkpointTimes: number[] = []
    const ticks = (minutes * 60_000) / TICK_MS
    for (let tick = 1; tick <= ticks; tick++) {
      vi.setSystemTime(Date.now() + TICK_MS)
      daemon.emit(bytesPerTick)
      const before = written.get('checkpoint') ?? 0
      await internals.writeSessionCheckpoint('tui', { final: false, teardown: false })
      if ((written.get('checkpoint') ?? 0) > before) {
        checkpointTimes.push(Date.now())
      }
    }
    await internals.historyManager.dispose()
    const gaps = checkpointTimes.slice(1).map((at, index) => at - checkpointTimes[index])
    return {
      logBytes: written.get('log') ?? 0,
      checkpointBytes: written.get('checkpoint') ?? 0,
      checkpoints: checkpointTimes.length,
      minGapMs: gaps.length > 0 ? Math.min(...gaps) : Infinity
    }
  }

  it('bounds a repainting TUI to one full checkpoint per minute and a small log', async () => {
    // ~140 KB/s per PTY: 24 GB over 3 h across 16 agent TUIs on X8.
    const result = await run(700 * 1024, 10)
    expect(result.minGapMs).toBeGreaterThanOrEqual(60_000)
    expect(result.checkpoints).toBeLessThanOrEqual(10)
    expect(result.logBytes).toBeLessThan(16 * 1024 * 1024)
  })

  it('keeps appending every byte of a quiet shell without full checkpoints', async () => {
    const result = await run(20 * 1024, 10)
    expect(result.checkpoints).toBe(0)
    expect(result.logBytes).toBeGreaterThanOrEqual(120 * 20 * 1024)
  })
})
