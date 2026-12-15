import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { fixture } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { relaunchApp, relaunchAppIfPossible, scheduleAppRelaunchExit } from './app-relaunch'

const { exit, relaunch, breadcrumb } = vi.hoisted(() => ({
  exit: vi.fn(),
  relaunch: vi.fn(),
  breadcrumb: vi.fn()
}))

vi.mock('electron', () => ({
  app: { relaunch, exit, commandLine: { hasSwitch: () => false } }
}))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: breadcrumb
}))

beforeEach(() => {
  exit.mockReset()
  relaunch.mockReset()
  breadcrumb.mockReset()
})

const idleStore = { flushPendingOrThrowAsync: async () => {} }

it('records a failed relaunch registration and rethrows it to the caller', () => {
  relaunch.mockImplementation(() => {
    throw new TypeError('relaunch unavailable')
  })
  expect(() => relaunchApp('admin-restart')).toThrow('relaunch unavailable')
  expect(breadcrumb).toHaveBeenLastCalledWith(
    'app_relaunch_failed',
    { reason: 'admin-restart' },
    'TypeError',
    undefined,
    'sync'
  )
})

it('treats a relaunch Electron could not register as a failure', () => {
  relaunch.mockReturnValue(false)
  expect(() => relaunchApp('renderer-request')).toThrow('could not register the relaunch')
  expect(breadcrumb).toHaveBeenLastCalledWith(
    'app_relaunch_failed',
    { reason: 'renderer-request' },
    'Error',
    undefined,
    'sync'
  )
})

it('records a failed relaunch without throwing when the caller quits either way', () => {
  relaunch.mockReturnValue(false)
  expect(() => relaunchAppIfPossible('gpu-fallback')).not.toThrow()
  expect(breadcrumb).toHaveBeenLastCalledWith(
    'app_relaunch_failed',
    { reason: 'gpu-fallback' },
    'Error',
    undefined,
    'sync'
  )
})

it('runs the committed teardown before exit after the paint delay', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const beforeExit = vi.fn()
  try {
    scheduleAppRelaunchExit(idleStore, beforeExit)
    expect(beforeExit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    expect(beforeExit).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  } finally {
    vi.useRealTimers()
  }
})

it('persists settings accepted after relaunch preflight before forcing exit', async () => {
  const appDir = mkdtempSync(join(tmpdir(), 'orca-relaunch-'))
  installFakeAppEnvironment({ getPath: () => appDir })
  try {
    const { store, authority, readState } = await fixture()
    const write = authority.pause()
    const settingsAtExit = Promise.withResolvers<string>()
    exit.mockImplementation(() => settingsAtExit.resolve(readState().settings.machineName))

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      scheduleAppRelaunchExit(store, () => {})
      store.updateSettings({ machineName: 'Edited from phone' })
      await vi.advanceTimersByTimeAsync(150)

      expect(exit).not.toHaveBeenCalled()
      write.finish.resolve()
      expect(await settingsAtExit.promise).toBe('Edited from phone')
    } finally {
      write.finish.resolve()
      vi.useRealTimers()
    }
  } finally {
    rmSync(appDir, { recursive: true, force: true })
  }
})

it('aborts a stalled settings flush and exits at the shutdown deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let flushSignal: AbortSignal | undefined
  try {
    scheduleAppRelaunchExit(
      {
        flushPendingOrThrowAsync: (options) => {
          flushSignal = options?.signal
          return new Promise<void>(() => {})
        }
      },
      () => {}
    )
    await vi.advanceTimersByTimeAsync(150 + 19_999)
    expect(exit).not.toHaveBeenCalled()
    expect(flushSignal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(flushSignal?.aborted).toBe(true)
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'Error')
  } finally {
    warn.mockRestore()
    vi.useRealTimers()
  }
})
