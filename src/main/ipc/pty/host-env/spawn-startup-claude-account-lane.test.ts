import { afterEach, describe, expect, it } from 'vitest'
import { resolvePtySpawnStartupTarget } from './spawn-startup-target'

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

afterEach(() => stubPlatform(originalPlatform))

describe('Claude account lane of a WSL session', () => {
  it('stays on the WSL lane when only the session names the distro', async () => {
    stubPlatform('win32')
    const worktreePath = '\\\\wsl$\\Ubuntu\\home\\dev\\repo'
    const args = {
      worktreeId: undefined,
      cwd: '/home/dev/repo',
      shellOverride: 'powershell.exe',
      preAdopted: true,
      projectRuntimeSource: { kind: 'sent' as const, projectRuntime: undefined },
      getSettings: undefined,
      resolveStartupCwd: (_id: string | undefined, cwd: string | undefined) => cwd
    }

    const wslSession = await resolvePtySpawnStartupTarget({
      ...args,
      sessionId: `repo-1::${worktreePath}@@a1b2c3d4`
    })
    expect(wslSession.claudeSelectionTarget).toEqual({ runtime: 'wsl', wslDistro: 'Ubuntu' })

    const hostSession = await resolvePtySpawnStartupTarget({
      ...args,
      cwd: 'C:\\repo',
      sessionId: 'repo-1::C:\\repo@@a1b2c3d4'
    })
    expect(hostSession.claudeSelectionTarget).toEqual({ runtime: 'host' })
  })
})
