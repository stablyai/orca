import { describe, expect, it } from 'vitest'
import { buildPluginWorkerEnv, pluginWorkerForkOptions } from './plugin-worker-env'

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

describe('pluginWorkerForkOptions', () => {
  it('sets windowsHide on win32 for Electron and non-Electron forks and keeps it unset elsewhere', () => {
    const env = { PATH: 'C:\\Windows' }
    const winElectron = pluginWorkerForkOptions(env, true, 'win32')
    expect(winElectron.windowsHide).toBe(true)
    expect(winElectron.detached).toBe(true)
    expect(winElectron.stdio).toEqual(['ignore', 'pipe', 'pipe', 'ipc', 'overlapped'])

    const winNode = pluginWorkerForkOptions(env, false, 'win32')
    expect(winNode.windowsHide).toBe(true)
    expect(winNode.detached).toBeUndefined()

    expect(pluginWorkerForkOptions(env, true, 'linux')).not.toHaveProperty('windowsHide')
    expect(pluginWorkerForkOptions(env, true, 'darwin')).not.toHaveProperty('windowsHide')
  })
})
