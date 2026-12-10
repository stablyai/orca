import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { exit: vi.fn() } }))

import {
  HARD_EXIT_WATCHDOG_SCRIPT,
  UPDATE_INSTALL_EXIT_TIMEOUT_MS,
  hardExitWatchdogDelayMs,
  updateInstallExitTimeoutMs
} from './update-install-exit-watchdog'
import {
  finishQuitTeardown,
  quitDiagnosticsDeadlineMs,
  quitTeardownDeadlineMs,
  quitWorkerStoreDeadlineMs,
  settleWithinMs
} from '../startup/quit/quit-teardown-deadline'
import { writeRuntimeRestartMarkerSync } from '../runtime/rpc/server/runtime-restart-marker-file'
import { getRuntimeRestartMarkerPath } from '../../shared/remote-runtime/bootstrap/runtime-restart-marker'

// Telemetry's shutdown bound (telemetry/client.ts) plus the trace flush bound (observability).
const DIAGNOSTICS_SHUTDOWN_BOUND_MS = 2_500

describe('Update exit budget', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // The NSIS check terminates whatever still runs from the install folder once its grace ends;
  // Orca must have exited on its own by then, while macOS and Linux keep the 20 s ceiling.
  it('exits before the installer stops install-folder processes and keeps 20 s macOS/Linux watchdog', () => {
    const check = readFileSync(join(process.cwd(), 'config/nsis/orca-process-check.nsh'), 'utf8')
    const grace = Number(/!define ORCA_UPDATE_EXIT_GRACE_MS (\d+)/.exec(check)?.[1])
    expect(grace).toBeGreaterThan(0)
    expect(updateInstallExitTimeoutMs('win32')).toBe(8_000)
    expect(updateInstallExitTimeoutMs('darwin')).toBe(20_000)
    expect(updateInstallExitTimeoutMs('linux')).toBe(20_000)
    expect(grace - updateInstallExitTimeoutMs('win32')).toBeGreaterThanOrEqual(2_000)
    // The outgoing app may be an older release whose update exit took up to 20 s.
    expect(grace - UPDATE_INSTALL_EXIT_TIMEOUT_MS).toBeGreaterThanOrEqual(2_000)
    // The detached hard-deadline backstop must also land inside the grace.
    expect(hardExitWatchdogDelayMs(updateInstallExitTimeoutMs('win32'))).toBeLessThan(grace)
  })

  // The watchdog arms when the install commits, slightly before quit starts, so teardown and the
  // worker store keep a 2 s margin under it when both hang.
  it.each([
    ['darwin', ['data-stores@14000', 'diagnostics@18000', 'quit@19000']],
    ['linux', ['data-stores@14000', 'diagnostics@18000', 'quit@19000']],
    ['win32', ['data-stores@4000', 'diagnostics@6000', 'quit@7000']]
  ] as const)(
    'finishes hung teardown, worker store and diagnostics before the exit watchdog on %s',
    async (platform, expected) => {
      vi.useFakeTimers()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const events: string[] = []
      const start = Date.now()
      void finishQuitTeardown({
        teardowns: [{ name: 'hung', promise: new Promise(() => {}) }],
        deadlineMs: quitTeardownDeadlineMs(true, platform),
        closeDataStores: async () => {
          events.push(`data-stores@${Date.now() - start}`)
        },
        closeWorkerStores: () => new Promise(() => {}),
        workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, platform),
        shutdownDiagnostics: async () => {
          events.push(`diagnostics@${Date.now() - start}`)
          await settleWithinMs(new Promise(() => {}), DIAGNOSTICS_SHUTDOWN_BOUND_MS)
        },
        diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
      }).then(() => events.push(`quit@${Date.now() - start}`))

      await vi.advanceTimersByTimeAsync(updateInstallExitTimeoutMs(platform) - 1)

      expect(events).toEqual(expected)
    }
  )

  // STA-21007: a multi-file extension save slower than the worker-store bound is not cut short, and
  // still lands before the exit watchdog when teardown used its whole deadline first.
  it.each([
    ['darwin', 17_500],
    ['win32', 7_500]
  ] as const)(
    'waits for a slow extension data-store save on %s update quit',
    async (platform, savedAt) => {
      vi.useFakeTimers()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const events: string[] = []
      const start = Date.now()
      void finishQuitTeardown({
        teardowns: [{ name: 'hung', promise: new Promise(() => {}) }],
        deadlineMs: quitTeardownDeadlineMs(true, platform),
        closeDataStores: () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              events.push(`data-stores-saved@${Date.now() - start}`)
              resolve()
            }, 3_500)
          }),
        closeWorkerStores: async () => {},
        workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, platform),
        shutdownDiagnostics: async () => {
          events.push(`diagnostics@${Date.now() - start}`)
        },
        diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
      }).then(() => events.push(`quit@${Date.now() - start}`))

      await vi.advanceTimersByTimeAsync(savedAt - 1)
      expect(events).toEqual([])
      await vi.advanceTimersByTimeAsync(updateInstallExitTimeoutMs(platform) - savedAt)
      expect(events).toEqual([
        `data-stores-saved@${savedAt}`,
        `diagnostics@${savedAt}`,
        `quit@${savedAt}`
      ])
    }
  )

  // #9447: no store may hold quit open forever; a wedged environment-store worker is cut at the
  // normal 20 s quit deadline while normal quits keep unbounded extension-store saves.
  it('preserves normal quit deadlines when not quitting for an update', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: string[] = []
    expect(quitTeardownDeadlineMs(false, 'darwin')).toBe(20_000)
    expect(quitTeardownDeadlineMs(false, 'win32')).toBe(20_000)
    expect(quitWorkerStoreDeadlineMs(false, 'darwin')).toBe(20_000)
    expect(quitWorkerStoreDeadlineMs(false, 'win32')).toBe(20_000)
    expect(quitDiagnosticsDeadlineMs(false)).toBeNull()
    void finishQuitTeardown({
      teardowns: [],
      deadlineMs: quitTeardownDeadlineMs(false, 'darwin'),
      closeDataStores: async () => {
        events.push('extension-stores')
      },
      closeWorkerStores: () => new Promise(() => {}),
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(false, 'darwin'),
      shutdownDiagnostics: async () => {},
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(false)
    }).then(() => events.push('quit'))

    await vi.advanceTimersByTimeAsync(19_999)
    expect(events).toEqual(['extension-stores'])
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['extension-stores', 'quit'])
  })
})

function spawnSleeper(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

function runHardWatchdog(env: Record<string, string>): ChildProcess {
  return spawn(process.execPath, ['-e', HARD_EXIT_WATCHDOG_SCRIPT], {
    stdio: 'ignore',
    env: { ...process.env, ...env }
  })
}

describe('hard exit watchdog helper', () => {
  it('kills a stuck parent and writes its record while the restart marker names it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hard-watchdog-'))
    const markerPath = join(dir, 'marker.json')
    const recordPath = join(dir, 'record.json')
    const sleeper = spawnSleeper()
    let helper: ChildProcess | null = null
    try {
      writeFileSync(
        markerPath,
        JSON.stringify({ reason: 'update', writtenAt: Date.now(), pid: sleeper.pid })
      )
      helper = runHardWatchdog({
        ORCA_UPDATE_EXIT_WATCHDOG_PID: String(sleeper.pid),
        ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS: '150',
        ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH: markerPath,
        ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH: recordPath
      })
      expect(await waitForExit(sleeper, 5_000)).toBe(true)
      expect(existsSync(recordPath)).toBe(true)
      expect(JSON.parse(readFileSync(recordPath, 'utf8'))).toMatchObject({
        event: 'install_exit_hard_watchdog_fired',
        pid: sleeper.pid
      })
    } finally {
      helper?.kill('SIGKILL')
      if (sleeper.pid) {
        try {
          process.kill(sleeper.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('leaves the parent alone once the restart marker no longer names it (disarmed)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hard-watchdog-'))
    const markerPath = join(dir, 'marker.json')
    const recordPath = join(dir, 'record.json')
    const sleeper = spawnSleeper()
    let helper: ChildProcess | null = null
    try {
      writeFileSync(
        markerPath,
        JSON.stringify({
          reason: 'update',
          writtenAt: Date.now(),
          pid: (sleeper.pid ?? 0) + 999_999
        })
      )
      helper = runHardWatchdog({
        ORCA_UPDATE_EXIT_WATCHDOG_PID: String(sleeper.pid),
        ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS: '150',
        ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH: markerPath,
        ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH: recordPath
      })
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(sleeper.exitCode).toBeNull()
      expect(() => process.kill(sleeper.pid ?? -1, 0)).not.toThrow()
      expect(existsSync(recordPath)).toBe(false)
    } finally {
      helper?.kill('SIGKILL')
      if (sleeper.pid) {
        try {
          process.kill(sleeper.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('still kills a stuck parent when the marker is missing (cleared by a metadata publish)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hard-watchdog-'))
    const markerPath = join(dir, 'marker.json')
    const recordPath = join(dir, 'record.json')
    const sleeper = spawnSleeper()
    let helper: ChildProcess | null = null
    try {
      helper = runHardWatchdog({
        ORCA_UPDATE_EXIT_WATCHDOG_PID: String(sleeper.pid),
        ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS: '150',
        ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH: markerPath,
        ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH: recordPath
      })
      expect(await waitForExit(sleeper, 5_000)).toBe(true)
      expect(existsSync(recordPath)).toBe(true)
    } finally {
      helper?.kill('SIGKILL')
      if (sleeper.pid) {
        try {
          process.kill(sleeper.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('exits promptly once the parent is gone instead of lingering in the install folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hard-watchdog-'))
    const markerPath = join(dir, 'marker.json')
    const recordPath = join(dir, 'record.json')
    const sleeper = spawnSleeper()
    let helper: ChildProcess | null = null
    try {
      writeFileSync(
        markerPath,
        JSON.stringify({ reason: 'update', writtenAt: Date.now(), pid: sleeper.pid })
      )
      helper = runHardWatchdog({
        ORCA_UPDATE_EXIT_WATCHDOG_PID: String(sleeper.pid),
        ORCA_UPDATE_EXIT_WATCHDOG_DELAY_MS: '5000',
        ORCA_UPDATE_EXIT_WATCHDOG_MARKER_PATH: markerPath,
        ORCA_UPDATE_EXIT_WATCHDOG_RECORD_PATH: recordPath
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      process.kill(sleeper.pid ?? -1, 'SIGKILL')
      expect(await waitForExit(sleeper, 5_000)).toBe(true)
      expect(await waitForExit(helper, 3_000)).toBe(true)
      expect(existsSync(recordPath)).toBe(false)
    } finally {
      helper?.kill('SIGKILL')
      if (sleeper.pid) {
        try {
          process.kill(sleeper.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)
})

describe('sync restart marker publish', () => {
  // A failed publish must not throw: arming the exit watchdogs continues right after it.
  it('does not throw when cleanup of a failed write also fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-marker-sync-'))
    try {
      const tempPath = `${getRuntimeRestartMarkerPath(dir)}.${process.pid}.tmp`
      mkdirSync(tempPath)
      // Non-empty: rmSync without recursive cannot remove it, so cleanup fails too.
      writeFileSync(join(tempPath, 'occupied'), 'x')
      expect(() => writeRuntimeRestartMarkerSync(dir, 'update')).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
