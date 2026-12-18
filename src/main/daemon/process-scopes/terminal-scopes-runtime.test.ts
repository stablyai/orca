import { describe, expect, it } from 'vitest'
import {
  probeNoExpandEnvironment,
  probeNoExpandEnvironmentAsync,
  resolveTerminalScopes
} from './terminal-scopes'
import {
  APP_PROVIDER_SLICE,
  resolveAppProviderOwnerScope,
  wrapProviderOwnerInTerminalScope,
  type AppProviderScopeDeps
} from './terminal-scopes-runtime'

const OWNER = '/opt/orca/bin/orca-provider-exec'
const OWNER_ARGS = [
  '--cli-input-fd7',
  '1000',
  '3000',
  'session',
  'stdin-end',
  '--',
  'claude',
  '${HOME}'
]
const UNIT = 'topo-daemon-1234-abcd.scope'
const TERMINAL_SLICE_PATH =
  '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/topo_ptys_topo_daemon_1234_abcd.slice'
const env = { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/home/u' }
const direct = { file: OWNER, args: OWNER_ARGS, env }

async function wrap(overrides: Partial<AppProviderScopeDeps> = {}) {
  const scope = await resolveAppProviderOwnerScope({
    platform: 'linux',
    uid: 1000,
    env,
    canonicalRuntimeDir: null,
    readDaemonScopeUnit: async () => UNIT,
    sliceExists: async (path) => path === TERMINAL_SLICE_PATH,
    findExecutable: async (name) => `/usr/bin/${name}`,
    supportsNoExpandEnvironment: async () => true,
    resolveManagerRuntimeDir: async () => env.XDG_RUNTIME_DIR,
    ...overrides
  })
  return wrapProviderOwnerInTerminalScope(OWNER, OWNER_ARGS, env, scope)
}

describe('wrapProviderOwnerInTerminalScope (app side)', () => {
  it('never binds an app-launched agent to the daemon', async () => {
    expect(APP_PROVIDER_SLICE).toBe('orca_agents.slice')
    expect((await wrap()).args.join(' ')).not.toContain('orca_ptys_')
  })

  it('launches the provider owner in an unbound slice with --expand-environment=no when supported', async () => {
    const launch = await wrap({ supportsNoExpandEnvironment: async () => true })
    expect(launch.file).toBe('/usr/bin/systemd-run')
    expect(launch.args.slice(0, 6)).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      '--expand-environment=no',
      `--slice=${APP_PROVIDER_SLICE}`
    ])
    expect(launch.args[6]).toMatch(
      new RegExp(`^--unit=topo_provider_topo_daemon_1234_abcd_${process.pid}_\\d+\\.scope$`)
    )
    // systemd-run execs in place (same pid); the owner argv follows unchanged, with no terminal limits.
    expect(launch.args.slice(launch.args.indexOf('--') + 1)).toEqual([OWNER, ...OWNER_ARGS])
    expect(launch.args.some((arg) => arg.startsWith('--property='))).toBe(false)
  })

  it('omits --expand-environment=no on older systemd that does not support the flag', async () => {
    const launch = await wrap({ supportsNoExpandEnvironment: async () => false })
    expect(launch.file).toBe('/usr/bin/systemd-run')
    expect(launch.args).not.toContain('--expand-environment=no')
    expect(launch.args.slice(0, 5)).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      `--slice=${APP_PROVIDER_SLICE}`
    ])
    expect(launch.args.slice(launch.args.indexOf('--') + 1)).toEqual([OWNER, ...OWNER_ARGS])
  })

  it('keeps the direct launch off Linux', async () => {
    expect(await wrap({ platform: 'darwin' })).toEqual(direct)
    expect(await wrap({ platform: 'win32' })).toEqual(direct)
  })

  it('stays direct until the daemon terminal slice proves scopes work', async () => {
    expect(await wrap({ sliceExists: async () => false })).toEqual(direct)
    expect(await wrap({ resolveManagerRuntimeDir: async () => null })).toEqual(direct)
  })

  it('ignores legacy or missing daemon scopes and a missing systemd-run', async () => {
    expect(await wrap({ readDaemonScopeUnit: async () => null })).toEqual(direct)
    expect(await wrap({ readDaemonScopeUnit: async () => 'app-topo-42.scope' })).toEqual(direct)
    expect(await wrap({ findExecutable: async () => null })).toEqual(direct)
  })

  it('stays direct when --expand-environment probe is inconclusive', async () => {
    expect(await wrap({ supportsNoExpandEnvironment: async () => null })).toEqual(direct)
  })

  it('falls back to direct launch when a bound terminal slice no longer exists', () => {
    const boundScope = {
      slice: 'topo_ptys_topo_daemon_1234_abcd.slice',
      sliceCgroupPath: TERMINAL_SLICE_PATH,
      systemdRun: '/usr/bin/systemd-run',
      envBinary: '/usr/bin/env',
      noExpandEnvironment: true,
      managerRuntimeDir: null,
      launchId: 'topo_daemon_1234_abcd'
    }
    expect(
      wrapProviderOwnerInTerminalScope(OWNER, OWNER_ARGS, env, boundScope, () => false)
    ).toEqual(direct)
    const wrapped = wrapProviderOwnerInTerminalScope(
      OWNER,
      OWNER_ARGS,
      env,
      boundScope,
      (path) => path === TERMINAL_SLICE_PATH
    )
    expect(wrapped.file).toBe('/usr/bin/systemd-run')
    expect(wrapped.args).toContain(`--slice=${boundScope.slice}`)
  })

  it('execs via /bin/sh when env restores session vars and executable path contains =', async () => {
    const scope = await resolveAppProviderOwnerScope({
      platform: 'linux',
      uid: 1000,
      env,
      canonicalRuntimeDir: null,
      readDaemonScopeUnit: async () => UNIT,
      sliceExists: async (path) => path === TERMINAL_SLICE_PATH,
      findExecutable: async (name) => `/usr/bin/${name}`,
      supportsNoExpandEnvironment: async () => true,
      resolveManagerRuntimeDir: async () => env.XDG_RUNTIME_DIR
    })
    const pathWithEquals = '/opt/orca=dev/bin/orca-provider-exec'
    const envWithDbus = { ...env, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }

    const wrappedWithEquals = wrapProviderOwnerInTerminalScope(
      pathWithEquals,
      OWNER_ARGS,
      envWithDbus,
      scope
    )
    expect(wrappedWithEquals.args.slice(wrappedWithEquals.args.indexOf('--') + 1)).toEqual([
      '/usr/bin/env',
      'DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus',
      '/bin/sh',
      '-c',
      'exec "$@"',
      '_',
      pathWithEquals,
      ...OWNER_ARGS
    ])

    const wrappedNormal = wrapProviderOwnerInTerminalScope(OWNER, OWNER_ARGS, envWithDbus, scope)
    expect(wrappedNormal.args.slice(wrappedNormal.args.indexOf('--') + 1)).toEqual([
      '/usr/bin/env',
      'DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus',
      OWNER,
      ...OWNER_ARGS
    ])

    const wrappedWithoutEnv = wrapProviderOwnerInTerminalScope(
      pathWithEquals,
      OWNER_ARGS,
      env,
      scope
    )
    expect(wrappedWithoutEnv.args.slice(wrappedWithoutEnv.args.indexOf('--') + 1)).toEqual([
      pathWithEquals,
      ...OWNER_ARGS
    ])
  })
})

describe('probeNoExpandEnvironment', () => {
  it('detects --expand-environment= support and treats failures or timeouts as inconclusive', async () => {
    expect(
      probeNoExpandEnvironment('/usr/bin/systemd-run', () => ({
        code: 0,
        timedOut: false,
        stdout: '     --expand-environment=BOOL    Control expansion of environment variables\n'
      }))
    ).toEqual({ supported: true, timedOut: false })

    expect(
      probeNoExpandEnvironment('/usr/bin/systemd-run', () => ({
        code: 0,
        timedOut: false,
        stdout: '     --scope                      Run this as scope rather than service\n'
      }))
    ).toEqual({ supported: false, timedOut: false })

    expect(
      probeNoExpandEnvironment('/usr/bin/systemd-run', () => ({
        code: 1,
        timedOut: false,
        stdout: ''
      }))
    ).toEqual({ supported: null, timedOut: false })

    expect(
      probeNoExpandEnvironment('/usr/bin/systemd-run', () => ({
        code: null,
        timedOut: true,
        stdout: ''
      }))
    ).toEqual({ supported: null, timedOut: true })

    expect(
      await probeNoExpandEnvironmentAsync('/usr/bin/systemd-run', async () => ({
        code: 1,
        timedOut: false,
        stdout: ''
      }))
    ).toEqual({ supported: null, timedOut: false })

    expect(
      await probeNoExpandEnvironmentAsync('/usr/bin/systemd-run', async () => ({
        code: null,
        timedOut: true,
        stdout: ''
      }))
    ).toEqual({ supported: null, timedOut: true })

    const timedOutResolution = resolveTerminalScopes({
      env: { PATH: '/usr/bin:/bin' },
      platform: 'linux',
      daemonScope: UNIT,
      unifiedCgroup: () => true,
      findExecutable: (name) => `/usr/bin/${name}`,
      run: () => ({ code: null, timedOut: true, stdout: '' })
    })
    expect(timedOutResolution.scopes).toEqual({ off: 'slice_unavailable', timedOut: true })

    const failedResolution = resolveTerminalScopes({
      env: { PATH: '/usr/bin:/bin' },
      platform: 'linux',
      daemonScope: UNIT,
      unifiedCgroup: () => true,
      findExecutable: (name) => `/usr/bin/${name}`,
      run: () => ({ code: 1, timedOut: false, stdout: '' })
    })
    expect(failedResolution.scopes).toEqual({ off: 'slice_unavailable' })
  })
})
