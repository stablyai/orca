import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { exit: vi.fn() } }))

import {
  LEGACY_UPDATE_INSTALL_EXIT_TIMEOUT_MS,
  UPDATE_INSTALL_EXIT_TIMEOUT_MS,
  updateInstallExitTimeoutMs
} from './update-install-exit-watchdog'
import {
  finishQuitTeardown,
  quitDataStoreDeadlineMs,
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
  // Orca must have exited on its own by then, with room for the installer's own startup.
  it('exits before the installer stops install-folder processes on all platforms', () => {
    const check = readFileSync(join(process.cwd(), 'config/nsis/orca-process-check.nsh'), 'utf8')
    const grace = Number(/!define ORCA_UPDATE_EXIT_GRACE_MS (\d+)/.exec(check)?.[1])
    expect(grace).toBeGreaterThan(0)
    expect(updateInstallExitTimeoutMs()).toBe(8_000)
    expect(UPDATE_INSTALL_EXIT_TIMEOUT_MS).toBe(8_000)
    expect(grace - updateInstallExitTimeoutMs()).toBeGreaterThanOrEqual(2_000)
    // The outgoing app may be an older release whose Windows update exit took up to 20 s.
    expect(grace - LEGACY_UPDATE_INSTALL_EXIT_TIMEOUT_MS).toBeGreaterThanOrEqual(2_000)
  })

  // The watchdog arms when the install commits, slightly before quit starts, so the data saves
  // keep a 2 s margin under it even when teardown, environment store, extension stores, and
  // diagnostics all hang on macOS, Linux, or Windows.
  it('finishes final saves 2 s before the exit watchdog and bounds data stores and diagnostics on update quit', async () => {
    vi.useFakeTimers()
    const events: string[] = []
    void finishQuitTeardown({
      teardowns: [{ name: 'hung', promise: new Promise(() => {}) }],
      deadlineMs: quitTeardownDeadlineMs(true),
      closeDataStores: () => {
        events.push(`data-stores@${Date.now()}`)
        return new Promise(() => {})
      },
      dataStoreDeadlineMs: quitDataStoreDeadlineMs(true),
      closeWorkerStores: () => new Promise(() => {}),
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(true),
      // Diagnostics start only once both store phases have finished.
      shutdownDiagnostics: async () => {
        events.push(`diagnostics@${Date.now()}`)
        await settleWithinMs(new Promise(() => {}), DIAGNOSTICS_SHUTDOWN_BOUND_MS)
      },
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(true)
    }).then(() => events.push(`quit@${Date.now()}`))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const start = Date.now()

    await vi.advanceTimersByTimeAsync(updateInstallExitTimeoutMs() - 1)

    const at = (name: string): number =>
      Number(events.find((event) => event.startsWith(`${name}@`))?.split('@')[1]) - start
    expect(events.map((event) => event.split('@')[0])).toEqual([
      'data-stores',
      'diagnostics',
      'quit'
    ])
    expect(at('data-stores')).toBe(4_000)
    expect(at('diagnostics')).toBeLessThanOrEqual(updateInstallExitTimeoutMs() - 2_000)
    expect(at('quit')).toBe(7_000)
    expect(quitTeardownDeadlineMs(true)).toBe(4_000)
    expect(quitWorkerStoreDeadlineMs(true)).toBe(2_000)
    expect(quitDataStoreDeadlineMs(true)).toBe(2_000)
    expect(quitDiagnosticsDeadlineMs(true)).toBe(1_000)
  })

  // #9447: no store may hold quit open forever; a wedged environment-store worker is cut at the
  // normal 20 s quit deadline while normal quits keep unbounded extension-store saves.
  it('preserves normal quit deadlines when not quitting for an update', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const events: string[] = []
    expect(quitTeardownDeadlineMs(false)).toBe(20_000)
    expect(quitWorkerStoreDeadlineMs(false)).toBe(20_000)
    expect(quitDataStoreDeadlineMs(false)).toBeNull()
    expect(quitDiagnosticsDeadlineMs(false)).toBeNull()
    void finishQuitTeardown({
      teardowns: [],
      deadlineMs: quitTeardownDeadlineMs(false),
      closeDataStores: async () => {
        events.push('extension-stores')
      },
      dataStoreDeadlineMs: quitDataStoreDeadlineMs(false),
      closeWorkerStores: () => new Promise(() => {}),
      workerStoreDeadlineMs: quitWorkerStoreDeadlineMs(false),
      shutdownDiagnostics: async () => {},
      diagnosticsDeadlineMs: quitDiagnosticsDeadlineMs(false)
    }).then(() => events.push('quit'))

    await vi.advanceTimersByTimeAsync(quitWorkerStoreDeadlineMs(false) - 1)
    expect(events).toEqual(['extension-stores'])
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['extension-stores', 'quit'])
  })
})
