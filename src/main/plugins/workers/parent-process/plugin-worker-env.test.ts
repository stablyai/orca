import { afterEach, describe, expect, it } from 'vitest'
import { delimiter, join } from 'node:path'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { buildPluginWorkerEnv, pluginWorkerEnv } from './plugin-worker-env'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')

function installAppEnvironment(
  userDataPath: string,
  options: { isPackaged?: boolean; cliLauncherPath?: string | null } = {}
): void {
  const environment: AppEnvironment = {
    getPath: (name) => (name === 'userData' ? userDataPath : '/tmp'),
    getAppPath: () => '/tmp',
    getVersion: () => '0.0.0-test',
    isPackaged: () => options.isPackaged ?? false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  if (options.cliLauncherPath !== undefined) {
    environment.getCliLauncherPath = () => options.cliLauncherPath ?? null
  }
  setAppEnvironment(environment)
}

/** The tests pin POSIX so a Windows test host does not pick another branch; packaged Windows is covered below. */
function usePlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  try {
    return fn()
  } finally {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  }
}

describe('pluginWorkerEnv', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
  })

  it('gives a host profile its own CLI, as terminals and agent children get it', () => {
    usePlatform('darwin', () => {
      const bin = join('/Applications', 'Orca.app', 'Contents', 'Resources', 'bin')
      const launcher = join(bin, 'orca')
      installAppEnvironment('/Users/ada/.config/orca', {
        isPackaged: true,
        cliLauncherPath: launcher
      })
      const env = pluginWorkerEnv()
      expect(env.ORCA_CLI_COMMAND).toBe(launcher)
      expect(env.ORCA_CLI_BIN_DIR).toBe(bin)
      expect(env.PATH?.split(delimiter)[0]).toBe(bin)
      expect(env.ORCA_USER_DATA_PATH).toBe('/Users/ada/.config/orca')
    })
  })

  it('puts the dev launcher on a dev worker PATH, as a dev terminal gets it', () => {
    usePlatform('linux', () => {
      installAppEnvironment('/tmp/profile', { isPackaged: false })
      const env = pluginWorkerEnv()
      // Dev sessions name no ORCA_CLI_COMMAND for terminals either; PATH carries `orca-dev`.
      expect(env.ORCA_CLI_COMMAND).toBeUndefined()
      expect(env.ORCA_CLI_BIN_DIR).toBe(join('/tmp/profile', 'cli', 'bin'))
      expect(env.PATH?.split(delimiter)[0]).toBe(join('/tmp/profile', 'cli', 'bin'))
    })
  })

  it('names the bundled launcher for a packaged host with no launcher hook', () => {
    // ElectronAppEnvironment has no getCliLauncherPath, so this is the packaged desktop path.
    const resourcesPath = '/opt/Orca/resources'
    const descriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resourcesPath })
    try {
      usePlatform('darwin', () => {
        installAppEnvironment('/Users/ada/.config/orca', { isPackaged: true })
        const env = pluginWorkerEnv()
        expect(env.ORCA_CLI_COMMAND).toBe(join(resourcesPath, 'bin', 'orca'))
        expect(env.ORCA_CLI_BIN_DIR).toBe(join(resourcesPath, 'bin'))
      })
      usePlatform('win32', () => {
        installAppEnvironment('C:\\Users\\ada\\AppData\\Roaming\\orca', { isPackaged: true })
        const env = pluginWorkerEnv()
        expect(env.ORCA_CLI_COMMAND).toBe(join(resourcesPath, 'bin', 'orca.exe'))
        expect(env.ORCA_CLI_BIN_DIR).toBeUndefined()
      })
    } finally {
      if (descriptor) {
        Object.defineProperty(process, 'resourcesPath', descriptor)
      } else {
        Reflect.deleteProperty(process, 'resourcesPath')
      }
    }
  })

  it('names the profile this app runs from over an inherited value', () => {
    installAppEnvironment('/tmp/profile')
    const previous = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = '/tmp/inherited'
    try {
      expect(pluginWorkerEnv().ORCA_USER_DATA_PATH).toBe('/tmp/profile')
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_USER_DATA_PATH
      } else {
        process.env.ORCA_USER_DATA_PATH = previous
      }
    }
  })
})

describe('buildPluginWorkerEnv', () => {
  const sessionEnv = {
    PATH: '/usr/bin',
    XDG_RUNTIME_DIR: '/run/user/1000',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
    GITHUB_TOKEN: 'secret'
  }

  it('passes session socket pointers so credential helpers and ssh-agent work', () => {
    expect(buildPluginWorkerEnv(sessionEnv, 'linux')).toEqual({
      PATH: '/usr/bin',
      XDG_RUNTIME_DIR: '/run/user/1000',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1'
    })
  })

  it('passes login names so CLIs that key logins by account can find them', () => {
    const logins = { USER: 'ada', LOGNAME: 'ada', USERNAME: 'ada' }
    expect(buildPluginWorkerEnv({ ...sessionEnv, ...logins }, 'darwin')).toMatchObject(logins)
    expect(buildPluginWorkerEnv({ username: 'ada' }, 'win32').USERNAME).toBe('ada')
  })

  it('passes TLS trust settings so plugins can reach servers signed by a corporate CA', () => {
    const tls = {
      NODE_EXTRA_CA_CERTS: '/etc/ssl/corp-ca.pem',
      NODE_USE_SYSTEM_CA: '1',
      SSL_CERT_FILE: '/etc/ssl/certs/ca-certificates.crt',
      SSL_CERT_DIR: '/etc/ssl/certs',
      GIT_SSL_CAINFO: '/etc/ssl/corp-ca.pem',
      GIT_SSL_CAPATH: '/etc/ssl/certs',
      CURL_CA_BUNDLE: '/etc/ssl/corp-ca.pem',
      REQUESTS_CA_BUNDLE: '/etc/ssl/corp-ca.pem'
    }
    expect(buildPluginWorkerEnv({ ...sessionEnv, ...tls }, 'linux')).toMatchObject(tls)
  })

  it("drops Chromium's disabled: bus marker so GLib falls back to $XDG_RUNTIME_DIR/bus", () => {
    const env = buildPluginWorkerEnv(
      { ...sessionEnv, DBUS_SESSION_BUS_ADDRESS: 'disabled:' },
      'linux'
    )
    expect(env).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS')
    expect(env.XDG_RUNTIME_DIR).toBe('/run/user/1000')
  })

  it('drops variables that load code into the worker or its git children', () => {
    const env = buildPluginWorkerEnv(
      {
        ...sessionEnv,
        NODE_OPTIONS: '--require /tmp/x.js',
        LD_PRELOAD: '/tmp/x.so',
        DYLD_INSERT_LIBRARIES: '/tmp/x.dylib',
        GIT_ASKPASS: '/tmp/askpass',
        GIT_TERMINAL_PROMPT: '1'
      },
      'linux'
    )
    expect(Object.keys(env).sort()).toEqual([
      'DBUS_SESSION_BUS_ADDRESS',
      'ELECTRON_RUN_AS_NODE',
      'GIT_TERMINAL_PROMPT',
      'PATH',
      'SSH_AUTH_SOCK',
      'XDG_RUNTIME_DIR'
    ])
    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
  })

  it('reads Windows variables case-insensitively and restores SystemRoot casing', () => {
    expect(
      buildPluginWorkerEnv(
        { Path: 'C:\\Windows', systemroot: 'C:\\Windows', SSH_AUTH_SOCK: '\\\\.\\pipe\\agent' },
        'win32'
      )
    ).toEqual({
      PATH: 'C:\\Windows',
      SystemRoot: 'C:\\Windows',
      SSH_AUTH_SOCK: '\\\\.\\pipe\\agent',
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1'
    })
  })

  it('passes Windows profile and ProgramData folders whatever the key casing', () => {
    const env = buildPluginWorkerEnv(
      {
        AppData: 'C:\\Users\\ada\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local',
        ProgramData: 'D:\\System data'
      },
      'win32'
    )
    expect(env.APPDATA).toBe('C:\\Users\\ada\\AppData\\Roaming')
    expect(env.LOCALAPPDATA).toBe('C:\\Users\\ada\\AppData\\Local')
    expect(env.PROGRAMDATA).toBe('D:\\System data')
  })

  it("points a worker's orca CLI at the profile Orca runs from", () => {
    expect(buildPluginWorkerEnv(sessionEnv, 'linux', '/home/ada/.config/orca-dev')).toMatchObject({
      ORCA_USER_DATA_PATH: '/home/ada/.config/orca-dev'
    })
    expect(
      buildPluginWorkerEnv({ ...sessionEnv, ORCA_USER_DATA_PATH: '/tmp/profile' }, 'linux')
        .ORCA_USER_DATA_PATH
    ).toBe('/tmp/profile')
  })
})
