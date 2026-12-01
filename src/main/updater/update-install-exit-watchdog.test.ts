import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { exit: vi.fn() } }))

import {
  UPDATE_INSTALL_EXIT_TIMEOUT_MS,
  updateInstallExitTimeoutMs
} from './update-install-exit-watchdog'
import {
  finishQuitTeardown,
  quitDiagnosticsDeadlineMs,
  quitTeardownDeadlineMs,
  quitWorkerStoreDeadlineMs,
  settleWithinMs
} from '../startup/quit/quit-teardown-deadline'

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
  })

  // The watchdog arms when the install commits, slightly before quit starts, so teardown and the
  // worker store keep a 2 s margin under it when both hang on macOS/Linux (20 s) and Windows (8 s).
  it('finishes hung teardown and worker-store phases 2 s before the exit watchdog on macOS/Linux', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: string[] = []
    const start = Date.now()
    void finishQuitTeardown({
      teardowns: [{ name: 'hung', promise: new Promise(() => {}) }],
      deadlineMs: quitTeardownDeadlineMs(true, 'darwin'),
      closeDataStores: async () => {
        events.push(`data-stores@${Date.now() - start}`)
      },
      closeWorkerStores: () => new Promise(() => {}),
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, 'darwin'),
      shutdownDiagnostics: async () => {
        events.push(`diagnostics@${Date.now() - start}`)
        await settleWithinMs(new Promise(() => {}), DIAGNOSTICS_SHUTDOWN_BOUND_MS)
      },
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
    }).then(() => events.push(`quit@${Date.now() - start}`))

    await vi.advanceTimersByTimeAsync(19_999)

    expect(events).toEqual(['data-stores@14000', 'diagnostics@18000', 'quit@19000'])
    expect(quitTeardownDeadlineMs(true, 'linux')).toBe(14_000)
    expect(quitWorkerStoreDeadlineMs(true, 'linux')).toBe(4_000)
  })

  it('finishes hung teardown and worker-store phases 2 s before the exit watchdog on Windows', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: string[] = []
    const start = Date.now()
    void finishQuitTeardown({
      teardowns: [{ name: 'hung', promise: new Promise(() => {}) }],
      deadlineMs: quitTeardownDeadlineMs(true, 'win32'),
      closeDataStores: async () => {
        events.push(`data-stores@${Date.now() - start}`)
      },
      closeWorkerStores: () => new Promise(() => {}),
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, 'win32'),
      shutdownDiagnostics: async () => {
        events.push(`diagnostics@${Date.now() - start}`)
        await settleWithinMs(new Promise(() => {}), DIAGNOSTICS_SHUTDOWN_BOUND_MS)
      },
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
    }).then(() => events.push(`quit@${Date.now() - start}`))

    await vi.advanceTimersByTimeAsync(7_999)

    expect(events).toEqual(['data-stores@4000', 'diagnostics@6000', 'quit@7000'])
  })

  // STA-21007: slow macOS/Linux final saves (> 4 s) and multi-file extension data-store closes (> 2 s)
  // must finish durably before diagnostics and app.quit() on update restarts.
  it('waits for slow macOS/Linux profile teardown and slow extension data-store closes on update quit', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: string[] = []
    const start = Date.now()
    const at = (): number => Date.now() - start
    const stateSave = new Promise<void>((resolve) => {
      setTimeout(() => {
        events.push(`state-saved@${at()}`)
        resolve()
      }, 6_000)
    })
    const resultPromise = finishQuitTeardown({
      teardowns: [{ name: 'state', promise: stateSave }],
      deadlineMs: quitTeardownDeadlineMs(true, 'darwin'),
      closeDataStores: () => {
        events.push(`data-stores-start@${at()}`)
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            events.push(`data-stores-saved@${at()}`)
            resolve()
          }, 3_500)
        })
      },
      closeWorkerStores: async () => {},
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, 'darwin'),
      shutdownDiagnostics: async () => {
        events.push(`diagnostics@${at()}`)
      },
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
    }).then((result) => {
      events.push(`quit@${at()}`)
      return result
    })

    await vi.advanceTimersByTimeAsync(10_000)
    const result = await resultPromise
    expect(result).toEqual({ teardownsFulfilled: true })
    expect(events).toEqual([
      'state-saved@6000',
      'data-stores-start@6000',
      'data-stores-saved@9500',
      'diagnostics@9500',
      'quit@9500'
    ])
  })

  it('does not cut slow extension data-store closes at 2 s on Windows update quit', async () => {
    vi.useFakeTimers()
    const events: string[] = []
    const start = Date.now()
    const at = (): number => Date.now() - start
    const resultPromise = finishQuitTeardown({
      teardowns: [],
      deadlineMs: quitTeardownDeadlineMs(true, 'win32'),
      closeDataStores: () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            events.push(`data-stores-saved@${at()}`)
            resolve()
          }, 3_500)
        }),
      closeWorkerStores: async () => {},
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true, 'win32'),
      shutdownDiagnostics: async () => {
        events.push(`diagnostics@${at()}`)
      },
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
    }).then((result) => {
      events.push(`quit@${at()}`)
      return result
    })

    await vi.advanceTimersByTimeAsync(3_499)
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await resultPromise).toEqual({ teardownsFulfilled: true })
    expect(events).toEqual(['data-stores-saved@3500', 'diagnostics@3500', 'quit@3500'])
  })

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
