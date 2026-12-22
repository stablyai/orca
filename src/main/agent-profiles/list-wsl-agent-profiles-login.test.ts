import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getWslGuestEnvironment: vi.fn(),
  runPreflightCommandInWsl: vi.fn()
}))

vi.mock('../wsl/execution/wsl-guest-environment', () => ({
  getWslGuestEnvironment: mocks.getWslGuestEnvironment
}))
vi.mock('../ipc/preflight/preflight-wsl-command', () => ({
  runPreflightCommandInWsl: mocks.runPreflightCommandInWsl
}))

import {
  listWslAgentProfiles,
  resolveWslCodexHomePath,
  resolveWslProfileHomeOverrides
} from './list-wsl-agent-profiles'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWslGuestEnvironment.mockResolvedValue({
    path: '/usr/bin',
    home: '/home/u',
    envBinary: '/usr/bin/env',
    agentProfileHomes: {
      hermesHome: '/login/hermes',
      codexHome: '/login/codex',
      piConfigDir: 'login-pi'
    }
  })
  mocks.runPreflightCommandInWsl.mockResolvedValue({
    stdout: '__ORCA_AGENT_PROFILE__work\n__ORCA_CODEX_HOME__/login/codex',
    stderr: ''
  })
})

describe('WSL profile discovery login homes', () => {
  it('keeps settings overrides ahead of guest login homes', () => {
    expect(
      resolveWslProfileHomeOverrides(
        { hermesHome: ' /settings/hermes ', codexHome: '' },
        { hermesHome: '/login/hermes', codexHome: '/login/codex' }
      )
    ).toEqual({
      hermesHome: '/settings/hermes',
      codexHome: '/login/codex',
      piConfigDir: undefined
    })
  })

  it('passes guest login home values into profile listing when settings are unset', async () => {
    await expect(listWslAgentProfiles({ distro: 'Ubuntu' }, 'hermes', {})).resolves.toEqual([
      'work'
    ])
    expect(mocks.getWslGuestEnvironment).toHaveBeenCalledWith('Ubuntu', 4_000)
    expect(mocks.runPreflightCommandInWsl.mock.calls[0][1]).toContain("'/login/hermes'")
  })

  it('does not probe or replace an explicit settings profile home', async () => {
    await listWslAgentProfiles({ distro: 'Ubuntu' }, 'codex', { codexHome: '/settings/codex' })
    expect(mocks.getWslGuestEnvironment).not.toHaveBeenCalled()
    expect(mocks.runPreflightCommandInWsl.mock.calls[0][1]).toContain("'/settings/codex'")
  })

  it('resolves the Codex home path from the guest login environment', async () => {
    await expect(resolveWslCodexHomePath({ distro: 'Ubuntu' })).resolves.toBe('/login/codex')
    expect(mocks.runPreflightCommandInWsl.mock.calls[0][1]).toContain("'/login/codex'")
  })
})
