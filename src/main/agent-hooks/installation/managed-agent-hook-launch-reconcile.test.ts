import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-hook-launch-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('XDG_CONFIG_HOME', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  rmSync(home, { recursive: true, force: true })
})

describe('reconcileManagedAgentHooksForLaunch', () => {
  it('installs missing hooks for a CLI present at launch', async () => {
    const cli = join(home, 'bin', process.platform === 'win32' ? 'muse.CMD' : 'muse')
    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(cli, '#!/bin/sh\nexit 0\n')
    if (process.platform !== 'win32') {
      chmodSync(cli, 0o755)
    }
    const settings = {
      ...getDefaultSettings(home),
      agentStatusHooksEnabled: true,
      disabledTuiAgents: [],
      agentCmdOverrides: { muse: cli }
    }
    const { reconcileManagedAgentHooksForLaunch } =
      await import('./managed-agent-hook-launch-reconcile')

    await reconcileManagedAgentHooksForLaunch(() => settings, 'muse')

    const { museHookService } = await import('../../muse/hook-service')
    const { getMuseConfigPath } = await import('../../muse/hook-settings')
    expect(museHookService.getStatus().state).toBe('installed')
    expect(existsSync(getMuseConfigPath())).toBe(true)
  })
})
