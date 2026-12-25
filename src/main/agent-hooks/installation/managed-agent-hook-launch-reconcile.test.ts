import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { getMuseConfigPath } from '../../muse/hook-settings'
import { installManagedAgentHooks } from './managed-agent-hook-controls'
import { reconcileManagedAgentHooksForLaunch } from './managed-agent-hook-launch-reconcile'

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-hook-launch-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('XDG_CONFIG_HOME', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe('reconcileManagedAgentHooksForLaunch', () => {
  it('installs hooks once for a CLI that appeared after the startup pass', async () => {
    const cli = join(home, 'bin', process.platform === 'win32' ? 'muse.CMD' : 'muse')
    const settings = {
      ...getDefaultSettings(home),
      agentStatusHooksEnabled: true,
      disabledTuiAgents: [],
      agentCmdOverrides: { muse: cli }
    }
    const launch = (runsInWsl = false) =>
      reconcileManagedAgentHooksForLaunch(
        () => settings,
        'muse',
        () => runsInWsl
      )

    await installManagedAgentHooks(settings, { agents: ['muse'] })
    await launch()
    expect(existsSync(getMuseConfigPath())).toBe(false)

    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(cli, '#!/bin/sh\nexit 0\n')
    chmodSync(cli, 0o755)
    await launch(true)
    expect(existsSync(getMuseConfigPath())).toBe(false)

    await launch()
    expect(existsSync(getMuseConfigPath())).toBe(true)

    rmSync(getMuseConfigPath())
    await launch()
    expect(existsSync(getMuseConfigPath())).toBe(false)
  })
})
