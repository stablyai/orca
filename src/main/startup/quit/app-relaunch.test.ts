import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { fixture } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { scheduleAppRelaunchExit } from './app-relaunch'

const { exit } = vi.hoisted(() => ({ exit: vi.fn() }))

vi.mock('electron', () => ({
  app: { relaunch: () => {}, exit, commandLine: { hasSwitch: () => false } }
}))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: () => {}
}))

beforeEach(() => {
  exit.mockReset()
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
