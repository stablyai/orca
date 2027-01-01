import { describe, expect, it } from 'vitest'
import { resolveStandaloneAppProviderOwnerScope } from './app-provider-owner-scope'
import {
  resolveAppProviderOwnerScope,
  wrapProviderOwnerInTerminalScope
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
const UNIT = 'orca-daemon-1234-abcd.scope'
const TERMINAL_SLICE_PATH =
  '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/orca_ptys_orca_daemon_1234_abcd.slice'
const env = { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000', HOME: '/home/u' }

describe('wrapProviderOwnerInTerminalScope (app side)', () => {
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
      resolveManagerRuntimeDir: async () => env.XDG_RUNTIME_DIR,
      pathExists: async () => false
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

  // An omitted policy lets one OOM-killed tool stop the agent; an unsupported one blocks every launch.
  it('keeps agents running after an OOM kill only where the user manager accepts the policy', async () => {
    const policyArgs = async (acceptsPolicy: boolean) => {
      const deps = {
        platform: 'linux' as const,
        uid: 1000,
        env,
        canonicalRuntimeDir: null,
        findExecutable: async (name: string) => `/usr/bin/${name}`,
        supportsNoExpandEnvironment: async () => true,
        resolveManagerRuntimeDir: async () => env.XDG_RUNTIME_DIR,
        pathExists: async () => true,
        runScopeProbe: async (_systemdRun: string, args: string[]) => ({
          code: acceptsPolicy || !args.some((arg) => arg.startsWith('--property=')) ? 0 : 1,
          timedOut: false
        })
      }
      const scopes = [
        await resolveStandaloneAppProviderOwnerScope(deps),
        await resolveAppProviderOwnerScope({
          ...deps,
          readDaemonScopeUnit: async () => UNIT,
          sliceExists: async () => true
        })
      ]
      return scopes.map((scope) => {
        const launch = wrapProviderOwnerInTerminalScope(OWNER, OWNER_ARGS, env, scope)
        expect(launch.file).toBe('/usr/bin/systemd-run')
        return launch.args
          .slice(0, launch.args.indexOf('--'))
          .filter((arg) => arg.startsWith('--property='))
      })
    }

    expect(await policyArgs(true)).toEqual([
      ['--property=OOMPolicy=continue', '--property=TimeoutStopSec=5s'],
      ['--property=OOMPolicy=continue', '--property=TimeoutStopSec=5s']
    ])
    expect(await policyArgs(false)).toEqual([[], []])
  })
})
