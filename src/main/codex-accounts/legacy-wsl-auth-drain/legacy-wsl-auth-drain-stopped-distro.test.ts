import { expect, it, vi } from 'vitest'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { drainLegacyWslRuntimeAuth } from './legacy-wsl-runtime-auth-drain'
import { LEGACY_HOME_ABSENT_EXIT } from './legacy-wsl-runtime-auth-drain-exit-codes'

vi.mock('../../wsl/execution/wsl-runner', () => ({ runWslProcess: vi.fn() }))
vi.mock('../../wsl/discovery/wsl-background-exec-gate', () => ({
  blockedWslDistroForExec: vi.fn()
}))

it('runs no later step in a distro that stopped after the first', async () => {
  vi.mocked(runWslProcess).mockResolvedValue({
    code: LEGACY_HOME_ABSENT_EXIT,
    stdout: '',
    stderr: '',
    timedOut: false,
    environmentResolved: true
  })
  vi.mocked(blockedWslDistroForExec).mockResolvedValue({ distro: 'Ubuntu', state: 'stopped' })
  const drain = drainLegacyWslRuntimeAuth({
    distro: 'Ubuntu',
    guestHomeLinuxPath: '/home/u',
    legacyPanePresent: false,
    resolveDestination: () => null
  })
  await expect(drain).rejects.toThrow('stopped')
  expect(runWslProcess).toHaveBeenCalledOnce()
})
