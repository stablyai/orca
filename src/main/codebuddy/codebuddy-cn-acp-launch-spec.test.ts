import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { applyCodeBuddyCnTerminalEnv } from '../ipc/pty/host-env/codebuddy-cn-config'
import { agentSessionSignInAccountEnv } from '../runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-sign-in-env'
import { resolveLaunchedAgent } from '../runtime/terminal/launch/runtime-agent-launch-resolution'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'
import { CODEBUDDY_CN_LAUNCH_SPEC } from './codebuddy-cn-acp-launch-spec'

beforeEach(() => {
  vi.stubEnv('CODEBUDDY_CN_CONFIG_DIR', undefined)
  vi.stubEnv('CODEBUDDY_CONFIG_DIR', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('CODEBUDDY_CN_LAUNCH_SPEC', () => {
  it('isolates codebuddy-cn account resolution and child CODEBUDDY_CONFIG_DIR from codebuddy', async () => {
    expect(acpLaunchSpecFor('codebuddy-cn')).toBe(CODEBUDDY_CN_LAUNCH_SPEC)
    expect(CODEBUDDY_CN_LAUNCH_SPEC.command).toBe('codebuddy')
    expect(CODEBUDDY_CN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual(['--acp'])

    // A shell-level CODEBUDDY_CONFIG_DIR belongs to international codebuddy and must not leak into codebuddy-cn.
    const shellEnv = { CODEBUDDY_CONFIG_DIR: '/intl/codebuddy' }
    const cnHome = await CODEBUDDY_CN_LAUNCH_SPEC.account.resolve({
      launchEnv: shellEnv,
      stateDirectory: '/state'
    })
    const intlHome = await CODEBUDDY_LAUNCH_SPEC.account.resolve({
      launchEnv: shellEnv,
      stateDirectory: '/state'
    })

    const defaultCnDir = join(homedir(), '.codebuddy-cn')
    expect(cnHome).toEqual({ variable: 'CODEBUDDY_CN_CONFIG_DIR', path: defaultCnDir })
    expect(intlHome).toEqual({ variable: 'CODEBUDDY_CONFIG_DIR', path: '/intl/codebuddy' })

    // The shared `codebuddy` binary reads CODEBUDDY_CONFIG_DIR, so the CN launch must override it.
    const cnEnv = CODEBUDDY_CN_LAUNCH_SPEC.account.environment(cnHome, {
      PATH: '/usr/bin',
      CODEBUDDY_CONFIG_DIR: '/intl/codebuddy'
    })
    expect(cnEnv.CODEBUDDY_CN_CONFIG_DIR).toBe(defaultCnDir)
    expect(cnEnv.CODEBUDDY_CONFIG_DIR).toBe(defaultCnDir)

    // Cross-variant account homes are refused so sessions cannot launch under the wrong region.
    expect(() => CODEBUDDY_CN_LAUNCH_SPEC.account.environment(intlHome, {})).toThrow(
      'CODEBUDDY_CN_CONFIG_DIR'
    )
    expect(() => CODEBUDDY_LAUNCH_SPEC.account.environment(cnHome, {})).toThrow(
      'CODEBUDDY_CONFIG_DIR'
    )
  })

  it('honors CODEBUDDY_CN_CONFIG_DIR overrides in both launch and sign-in environments', async () => {
    const customDir = join(homedir(), 'custom-codebuddy-cn')
    const home = await CODEBUDDY_CN_LAUNCH_SPEC.account.resolve({
      launchEnv: { CODEBUDDY_CN_CONFIG_DIR: customDir },
      stateDirectory: '/state'
    })
    expect(home).toEqual({ variable: 'CODEBUDDY_CN_CONFIG_DIR', path: customDir })

    // Sign-in terminals run the same `codebuddy` binary and need CODEBUDDY_CONFIG_DIR set too.
    expect(agentSessionSignInAccountEnv('codebuddy-cn', home, {})).toEqual({
      CODEBUDDY_CN_CONFIG_DIR: customDir,
      CODEBUDDY_CONFIG_DIR: customDir
    })
  })

  it('preserves codebuddy-cn identity and overrides inherited CODEBUDDY_CONFIG_DIR for terminal launches', () => {
    expect(resolveLaunchedAgent('codebuddy', 'codebuddy-cn')).toBe('codebuddy-cn')
    expect(resolveLaunchedAgent('codebuddy --dangerously-skip-permissions', 'codebuddy-cn')).toBe(
      'codebuddy-cn'
    )
    expect(resolveLaunchedAgent('codebuddy --print hello', 'codebuddy-cn')).toBeNull()

    const defaultCnDir = join(homedir(), '.codebuddy-cn')
    const defaultEnv: Record<string, string> = {}
    applyCodeBuddyCnTerminalEnv(defaultEnv, { launchAgent: 'codebuddy-cn', isWsl: false })
    expect(defaultEnv.CODEBUDDY_CONFIG_DIR).toBe(defaultCnDir)

    // An inherited international CODEBUDDY_CONFIG_DIR must be overridden for codebuddy-cn.
    const inheritedIntlEnv: Record<string, string> = { CODEBUDDY_CONFIG_DIR: '/intl/codebuddy' }
    applyCodeBuddyCnTerminalEnv(inheritedIntlEnv, { launchAgent: 'codebuddy-cn', isWsl: false })
    expect(inheritedIntlEnv.CODEBUDDY_CONFIG_DIR).toBe(defaultCnDir)

    const overrideDir = join(homedir(), 'alt-codebuddy-cn')
    const overrideEnv: Record<string, string> = {
      CODEBUDDY_CONFIG_DIR: '/intl/codebuddy',
      CODEBUDDY_CN_CONFIG_DIR: overrideDir
    }
    applyCodeBuddyCnTerminalEnv(overrideEnv, { launchAgent: 'codebuddy-cn', isWsl: false })
    expect(overrideEnv.CODEBUDDY_CONFIG_DIR).toBe(overrideDir)

    // International codebuddy must keep its inherited CODEBUDDY_CONFIG_DIR untouched.
    const intlEnv: Record<string, string> = { CODEBUDDY_CONFIG_DIR: '/intl/codebuddy' }
    applyCodeBuddyCnTerminalEnv(intlEnv, { launchAgent: 'codebuddy', isWsl: false })
    expect(intlEnv.CODEBUDDY_CONFIG_DIR).toBe('/intl/codebuddy')
  })

  it('maps WSL codebuddy-cn terminal launches to the WSL guest home and forwards via WSLENV', () => {
    const wslDefaultEnv: Record<string, string> = {
      CODEBUDDY_CONFIG_DIR: '/intl/codebuddy'
    }
    applyCodeBuddyCnTerminalEnv(wslDefaultEnv, {
      launchAgent: 'codebuddy-cn',
      isWsl: true,
      wslDistro: 'Ubuntu',
      wslGuestHome: '\\\\wsl.localhost\\Ubuntu\\home\\alice'
    })
    expect(wslDefaultEnv.CODEBUDDY_CONFIG_DIR).toBe('/home/alice/.codebuddy-cn')
    expect(wslDefaultEnv.WSLENV?.split(':')).toContain('CODEBUDDY_CONFIG_DIR/u')

    // A Windows host path in CODEBUDDY_CN_CONFIG_DIR must not leak into the WSL guest.
    const wslHostOverrideEnv: Record<string, string> = {
      CODEBUDDY_CN_CONFIG_DIR: 'C:\\Users\\alice\\.codebuddy-cn'
    }
    applyCodeBuddyCnTerminalEnv(wslHostOverrideEnv, {
      launchAgent: 'codebuddy-cn',
      isWsl: true,
      wslDistro: 'Ubuntu',
      wslGuestHome: '/home/alice'
    })
    expect(wslHostOverrideEnv.CODEBUDDY_CONFIG_DIR).toBe('/home/alice/.codebuddy-cn')
    expect(wslHostOverrideEnv.WSLENV?.split(':')).toContain('CODEBUDDY_CONFIG_DIR/u')

    // A guest-valid override (POSIX, tilde, or same-distro UNC) is honored in WSL.
    const wslLinuxOverrideEnv: Record<string, string> = {
      CODEBUDDY_CN_CONFIG_DIR: '~/.custom-codebuddy-cn'
    }
    applyCodeBuddyCnTerminalEnv(wslLinuxOverrideEnv, {
      launchAgent: 'codebuddy-cn',
      isWsl: true,
      wslDistro: 'Ubuntu',
      wslGuestHome: '/home/alice'
    })
    expect(wslLinuxOverrideEnv.CODEBUDDY_CONFIG_DIR).toBe('/home/alice/.custom-codebuddy-cn')

    // When the WSL guest home is unavailable, clear any inherited international dir rather than leaking it.
    const wslUnavailableEnv: Record<string, string> = {
      CODEBUDDY_CONFIG_DIR: '/intl/codebuddy'
    }
    applyCodeBuddyCnTerminalEnv(wslUnavailableEnv, {
      launchAgent: 'codebuddy-cn',
      isWsl: true,
      wslDistro: 'Ubuntu',
      wslGuestHome: null
    })
    expect(wslUnavailableEnv.CODEBUDDY_CONFIG_DIR).toBeUndefined()
  })
})
