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
