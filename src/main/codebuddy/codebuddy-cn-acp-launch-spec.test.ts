import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { applyCodeBuddyCnTerminalEnv } from '../ipc/pty/host-env/codebuddy-cn-config'
import { agentSessionSignInAccountEnv } from '../runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-sign-in-env'
import { resolveLaunchedAgent } from '../runtime/terminal/launch/runtime-agent-launch-resolution'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'
import { CODEBUDDY_CN_LAUNCH_SPEC } from './codebuddy-cn-acp-launch-spec'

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

  it('preserves codebuddy-cn identity and isolates terminal CODEBUDDY_CONFIG_DIR', () => {
    expect(resolveLaunchedAgent('codebuddy', 'codebuddy-cn')).toBe('codebuddy-cn')
    expect(resolveLaunchedAgent('codebuddy --dangerously-skip-permissions', 'codebuddy-cn')).toBe(
      'codebuddy-cn'
    )
    expect(resolveLaunchedAgent('codebuddy --print hello', 'codebuddy-cn')).toBeNull()

    const defaultEnv: Record<string, string> = {}
    applyCodeBuddyCnTerminalEnv(defaultEnv, { launchAgent: 'codebuddy-cn', isWsl: false })
    expect(defaultEnv.CODEBUDDY_CONFIG_DIR).toBe(join(homedir(), '.codebuddy-cn'))

    const overrideDir = join(homedir(), 'alt-codebuddy-cn')
    const overrideEnv: Record<string, string> = { CODEBUDDY_CN_CONFIG_DIR: overrideDir }
    applyCodeBuddyCnTerminalEnv(overrideEnv, { launchAgent: 'codebuddy-cn', isWsl: false })
    expect(overrideEnv.CODEBUDDY_CONFIG_DIR).toBe(overrideDir)

    const intlEnv: Record<string, string> = {}
    applyCodeBuddyCnTerminalEnv(intlEnv, { launchAgent: 'codebuddy', isWsl: false })
    expect(intlEnv.CODEBUDDY_CONFIG_DIR).toBeUndefined()
  })
})
