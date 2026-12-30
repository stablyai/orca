import { afterEach, describe, expect, it } from 'vitest'
import { delimiter, join } from 'node:path'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  buildPluginWorkerEnv,
  pluginWorkerEnv,
  pluginWorkerLaunchOptions
} from './plugin-worker-env'

const APP_ENV_SLOT = Symbol.for('orca.host.appEnvironment')

describe('pluginWorkerEnv', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

  afterEach(() => {
    Reflect.deleteProperty(globalThis, APP_ENV_SLOT)
    Object.defineProperty(process, 'platform', platform ?? {})
    if (resourcesPath) {
      Object.defineProperty(process, 'resourcesPath', resourcesPath)
    } else {
      Reflect.deleteProperty(process, 'resourcesPath')
    }
  })

  // Else the end of Orca would also end what a plugin moved into a group of its own on purpose.
  it('lets only a connection holder lead a process group that ends with Orca', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const launch = (holdsConnection: boolean) =>
      pluginWorkerLaunchOptions({}, { electronFork: true, backend: true, holdsConnection })
    expect(launch(false)).toMatchObject({
      detached: false,
      env: { ORCA_PLUGIN_WORKER_PARENT_WATCHDOG: 'backend' }
    })
    expect(launch(true)).toMatchObject({
      detached: true,
      env: { ORCA_PLUGIN_WORKER_PARENT_WATCHDOG: 'backend-group' }
    })
  })

  it.each([
    ['darwin', 'orca'],
    ['win32', 'orca.exe']
  ])("gives a packaged %s worker its own app's CLI, not one on the user PATH", (os, launcher) => {
    const bin = join('/opt/Orca/resources', 'bin')
    Object.defineProperty(process, 'platform', { configurable: true, value: os })
    Object.defineProperty(process, 'resourcesPath', {
      configurable: true,
      value: '/opt/Orca/resources'
    })
    setAppEnvironment({
      getPath: () => '/profile',
      getAppPath: () => '/app',
      getVersion: () => '0.0.0-test',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const env = pluginWorkerEnv()
    expect(env.ORCA_CLI_COMMAND).toBe(join(bin, launcher))
    expect(env.PATH?.split(os === 'win32' ? ';' : delimiter)[0]).toBe(bin)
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

  it('passes the inherited proxy route but never a proxy login', () => {
    const route = {
      https_proxy: 'http://proxy.example:3128',
      ALL_PROXY: 'proxy.example:3128',
      NO_PROXY: 'localhost:8080,.internal:443',
      NODE_USE_ENV_PROXY: '1'
    }
    const env = buildPluginWorkerEnv(
      {
        ...route,
        HTTPS_PROXY: 'http://user:secret@proxy.example:3128',
        HTTP_PROXY: 'user:secret@proxy.example:3128',
        http_proxy: 'http://user@proxy.example:3128',
        all_proxy: 'socks5:/user:secret@proxy.example:1080'
      },
      'linux'
    )
    expect(env).toEqual({
      ...route,
      NO_PROXY: 'localhost:8080,.internal:443,localhost,127.0.0.1,::1',
      no_proxy: 'localhost:8080,.internal:443,localhost,127.0.0.1,::1',
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1'
    })
  })

  it('applies the proxy login rule to any Windows key casing', () => {
    expect(
      buildPluginWorkerEnv(
        {
          Https_Proxy: 'http://user:secret@proxy.example:3128',
          http_proxy: 'http://proxy.example:3128',
          no_proxy: '.internal'
        },
        'win32'
      )
    ).toEqual({
      HTTP_PROXY: 'http://proxy.example:3128',
      NO_PROXY: '.internal,localhost,127.0.0.1,::1',
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1'
    })
  })

  it('passes only proxy values that both worker runtimes can start with', () => {
    expect(
      buildPluginWorkerEnv(
        {
          https_proxy: 'socks5h://proxy.example:1080',
          http_proxy: 'proxy.example:80',
          NO_PROXY: '*'
        },
        'linux'
      )
    ).toEqual({
      http_proxy: 'http://proxy.example:80',
      NO_PROXY: '*',
      no_proxy: '*',
      GIT_TERMINAL_PROMPT: '0',
      ELECTRON_RUN_AS_NODE: '1'
    })
  })
})

describe('pluginWorkerLaunchOptions', () => {
  it('sets windowsHide on win32 for Electron and non-Electron forks and keeps it unset elsewhere', () => {
    const env = { PATH: 'C:\\Windows' }
    const winElectron = pluginWorkerLaunchOptions(env, {
      electronFork: true,
      backend: false,
      platform: 'win32'
    })
    expect(winElectron.windowsHide).toBe(true)
    expect(winElectron.detached).toBe(true)
    expect(winElectron.stdio).toEqual(['ignore', 'pipe', 'pipe', 'ipc', 'overlapped'])

    const winNode = pluginWorkerLaunchOptions(env, {
      electronFork: false,
      backend: false,
      platform: 'win32'
    })
    expect(winNode.windowsHide).toBe(true)
    expect(winNode.detached).toBeUndefined()

    expect(
      pluginWorkerLaunchOptions(env, { electronFork: true, backend: false, platform: 'linux' })
    ).not.toHaveProperty('windowsHide')
    expect(
      pluginWorkerLaunchOptions(env, { electronFork: true, backend: false, platform: 'darwin' })
    ).not.toHaveProperty('windowsHide')
  })
})
