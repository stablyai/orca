import { EventEmitter } from 'node:events'
import os from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdaterSetup } from './updater-setup'

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
  autoUpdater: new EventEmitter(),
  powerMonitor: new EventEmitter()
}))

class InstallFailureCauseUpdater extends UpdaterSetup {
  describeFailure(error: unknown): string {
    return this.withInstallFailureCause('Install failed.', error)
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps an emoji that straddles the install failure cause cap whole', () => {
  // Pin the redacted identity so the host username or home cannot rewrite the fixture.
  const homedir = '/home/orca-test-user'
  vi.spyOn(os, 'homedir').mockReturnValue(homedir)
  vi.spyOn(os, 'userInfo').mockReturnValue({
    uid: 1000,
    gid: 1000,
    username: 'orca-test-user',
    homedir,
    shell: null
  })
  const kept = 'a'.repeat(199)

  const message = new InstallFailureCauseUpdater().describeFailure(new Error(`${kept}🟢tail`))

  expect(message).toBe(`Install failed. (${kept})`)
})
