import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolvePtySpawnStartupTarget } from './spawn-startup-target'

const wslDirectoryProbe = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../../../wsl/filesystem/unc-path-access', async (original) => ({
  ...(await original<object>()),
  wslUncDirectoryExistsAsync: wslDirectoryProbe
}))

const platform = process.platform
beforeEach(() => void Object.defineProperty(process, 'platform', { value: 'win32' }))
afterEach(() => void Object.defineProperty(process, 'platform', { value: platform }))

it('never checks a Linux start folder for a view that only attaches: the check boots its distro', async () => {
  const target = await resolvePtySpawnStartupTarget({
    worktreeId: undefined,
    cwd: '/home/me/app',
    sessionId: 'session-1',
    shellOverride: undefined,
    plannedPty: { shellOverride: 'wsl.exe', terminalWindowsWslDistro: 'qarun' },
    projectRuntimeSource: { kind: 'sent', projectRuntime: undefined },
    preAdopted: false,
    getSettings: undefined,
    resolveStartupCwd: (_id, cwd) =>
      cwd === '.' ? '\\\\wsl.localhost\\qarun\\home\\me\\app' : cwd,
    wslStartHold: { wslPassiveRestore: true, sessionId: 'session-1', attachOnly: true }
  })
  expect(wslDirectoryProbe).not.toHaveBeenCalled()
  expect(target).toMatchObject({ cwd: '/home/me/app', expectedWslDistro: 'qarun' })
})
