import { describe, expect, it } from 'vitest'
import { APP_PROVIDER_SLICE, wrapProviderOwnerInTerminalScope } from './terminal-scopes-runtime'

const OWNER = '/opt/orca/bin/orca-provider-exec'
const OWNER_ARGS = ['--cli-input-fd7', '1000', '3000', 'session', 'stdin-end', '--', 'claude']
const UNIT = 'orca-daemon-1234-abcd.scope'
const TERMINAL_SLICE_PATH =
  '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/orca_ptys_orca_daemon_1234_abcd.slice'
const env = { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/home/u' }
const direct = { file: OWNER, args: OWNER_ARGS, env }

function wrap(overrides: Parameters<typeof wrapProviderOwnerInTerminalScope>[3] = {}) {
  return wrapProviderOwnerInTerminalScope(OWNER, OWNER_ARGS, env, {
    platform: 'linux',
    uid: 1000,
    daemonScopeUnit: () => UNIT,
    sliceExists: (path) => path === TERMINAL_SLICE_PATH,
    findExecutable: (name) => `/usr/bin/${name}`,
    ...overrides
  })
}

describe('wrapProviderOwnerInTerminalScope (app side)', () => {
  it('never binds an app-launched agent to the daemon', () => {
    expect(APP_PROVIDER_SLICE).toBe('orca_agents.slice')
    expect(wrap().args.join(' ')).not.toContain('orca_ptys_')
  })

  it('launches the provider owner in an unbound slice once the terminal slice exists', () => {
    const launch = wrap()
    expect(launch.file).toBe('/usr/bin/systemd-run')
    expect(launch.args.slice(0, 5)).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      `--slice=${APP_PROVIDER_SLICE}`
    ])
    expect(launch.args[5]).toMatch(
      new RegExp(`^--unit=orca_provider_orca_daemon_1234_abcd_${process.pid}_\\d+\\.scope$`)
    )
    // systemd-run execs in place (same pid); the owner argv follows unchanged, with no terminal limits.
    expect(launch.args.slice(launch.args.indexOf('--') + 1)).toEqual([OWNER, ...OWNER_ARGS])
    expect(launch.args.some((arg) => arg.startsWith('--property='))).toBe(false)
  })

  it('keeps the direct launch off Linux', () => {
    expect(wrap({ platform: 'darwin' })).toEqual(direct)
    expect(wrap({ platform: 'win32' })).toEqual(direct)
  })

  it('stays direct until the daemon terminal slice proves scopes work', () => {
    expect(wrap({ sliceExists: () => false })).toEqual(direct)
  })

  it('ignores legacy or missing daemon scopes and a missing systemd-run', () => {
    expect(wrap({ daemonScopeUnit: () => null })).toEqual(direct)
    expect(wrap({ daemonScopeUnit: () => 'app-orca-42.scope' })).toEqual(direct)
    expect(wrap({ findExecutable: () => null })).toEqual(direct)
  })
})
