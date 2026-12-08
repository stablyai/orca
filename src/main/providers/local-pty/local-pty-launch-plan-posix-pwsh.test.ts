import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as posixPwsh from '../../pty/shell-startup/posix-pwsh'

const { resolvePosixPaneShellPathForSpawn } = vi.hoisted(() => ({
  resolvePosixPaneShellPathForSpawn:
    vi.fn<(shellPath: string, spawnPathValue?: string) => Promise<string>>()
}))

vi.mock('../../pty/shell-startup/posix-pwsh', async (importOriginal) => ({
  ...(await importOriginal<typeof posixPwsh>()),
  resolvePosixPaneShellPathForSpawn
}))

vi.mock('./local-pty-executable-spawn', () => ({
  ensureNodePtySpawnHelperExecutable: vi.fn()
}))

import { createLocalPtyLaunchPlan, DeferredLocalPtyLaunchPlan } from './local-pty-launch-plan'

describe('local POSIX pwsh launch plan', () => {
  let originalPlatform: PropertyDescriptor | undefined

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    resolvePosixPaneShellPathForSpawn.mockReset()
  })

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('defers a bare pwsh until its install path resolves', async () => {
    resolvePosixPaneShellPathForSpawn.mockResolvedValue('/opt/microsoft/powershell/7/pwsh')
    const spawn = { cwd: '/tmp', cols: 80, rows: 24, shellOverride: 'pwsh', env: { PATH: '/bin' } }

    const plan = createLocalPtyLaunchPlan(spawn, () => ({}))

    expect(plan).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    if (!(plan instanceof DeferredLocalPtyLaunchPlan)) {
      throw new Error('Expected a deferred launch plan')
    }
    const finish = await plan.settle()
    expect(finish().shellPath).toBe('/opt/microsoft/powershell/7/pwsh')
    expect(resolvePosixPaneShellPathForSpawn).toHaveBeenCalledWith('pwsh', '/bin')
  })

  it('resolves without the legacy shim dirs that finalization strips from PATH', async () => {
    resolvePosixPaneShellPathForSpawn.mockResolvedValue('/bin/pwsh')
    const env = {
      PATH: '/workspace/orca-terminal-attribution/posix:/shim:/bin',
      ORCA_ATTRIBUTION_SHIM_DIR: '/shim'
    }
    const spawn = { cwd: '/tmp', cols: 80, rows: 24, shellOverride: 'pwsh', env }

    const plan = createLocalPtyLaunchPlan(spawn, () => ({}))

    expect(plan).toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    expect(resolvePosixPaneShellPathForSpawn).toHaveBeenCalledWith('pwsh', '/bin')
  })

  // The AppImage helper splits PATH on the host delimiter, which is `;` on a Windows host.
  it.skipIf(process.platform === 'win32')(
    "resolves without the AppImage's own PATH entries that the spawn environment strips",
    async () => {
      resolvePosixPaneShellPathForSpawn.mockResolvedValue('/bin/pwsh')
      const env = { PATH: '/tmp/.mount_orca/usr/bin:/bin', APPDIR: '/tmp/.mount_orca' }
      const spawn = { cwd: '/tmp', cols: 80, rows: 24, shellOverride: 'pwsh', env }

      createLocalPtyLaunchPlan(spawn, () => ({}))

      expect(resolvePosixPaneShellPathForSpawn).toHaveBeenCalledWith('pwsh', '/bin')
    }
  )

  it('plans other shells synchronously without resolving', () => {
    const spawn = { cwd: '/tmp', cols: 80, rows: 24, shellOverride: '/bin/zsh' }

    const plan = createLocalPtyLaunchPlan(spawn, () => ({}))

    expect(plan).not.toBeInstanceOf(DeferredLocalPtyLaunchPlan)
    expect('shellPath' in plan && plan.shellPath).toBe('/bin/zsh')
    expect(resolvePosixPaneShellPathForSpawn).not.toHaveBeenCalled()
  })
})
