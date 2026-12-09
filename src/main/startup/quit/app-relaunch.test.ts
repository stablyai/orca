import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
