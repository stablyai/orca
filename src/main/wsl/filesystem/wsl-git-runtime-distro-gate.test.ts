// A `C:\` project whose runtime is WSL runs its Git in that distro, so a path-only check misses it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GateModule from '../discovery/wsl-background-distro-gate'

vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof GateModule>()),
  readWslDistroRunningState: async () => 'stopped'
}))

import { setLocalGitRuntimeRouter } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { blockedWslGitForPath } from './wsl-unc-access-gate'
import { resetWslStoppedDistroHoldsForTests } from './wsl-stopped-distro-hold'
import { seedWslMappedDriveAnswers } from './wsl-mapped-drive-last-known'
import { lastKnownWslMappedDrives } from './wsl-mapped-drive-last-known-read'

const platform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  setLocalGitRuntimeRouter(() => 'GitRuntimeDistro')
})

afterEach(() => {
  lastKnownWslMappedDrives.clear()
  setLocalGitRuntimeRouter(null)
  Object.defineProperty(process, 'platform', { value: platform })
})

describe('the Git pre-check for a Windows-drive project', () => {
  it('blocks a C:\\ path whose runtime distro is stopped', async () => {
    expect(await blockedWslGitForPath('C:\\src\\app')).toEqual({
      distro: 'GitRuntimeDistro',
      state: 'stopped'
    })
  })

  it('never asks the router about a drive mapped into a stopped distro', async () => {
    seedWslMappedDriveAnswers([{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu', at: 1 }])
    const router = vi.fn(() => 'GitRuntimeDistro')
    setLocalGitRuntimeRouter(router)

    expect(await blockedWslGitForPath('W:\\group')).toEqual({ distro: 'Ubuntu', state: 'stopped' })
    expect(router).not.toHaveBeenCalled()
  })
})
