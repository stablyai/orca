import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { appMock, switches } = vi.hoisted(() => {
  const switches = new Map<string, string>()
  const argvSwitch = (name: string): string | undefined => {
    const argument = process.argv.find(
      (value) => value === `--${name}` || value.startsWith(`--${name}=`)
    )
    if (argument === undefined) {
      return undefined
    }
    return argument.includes('=') ? argument.slice(argument.indexOf('=') + 1) : ''
  }
  const commandLine = {
    hasSwitch: vi.fn((name: string) => switches.has(name) || argvSwitch(name) !== undefined),
    appendSwitch: vi.fn((name: string, value?: string) => {
      switches.set(name, value ?? '')
    }),
    getSwitchValue: vi.fn((name: string) => switches.get(name) ?? argvSwitch(name) ?? '')
  }
  return {
    switches,
    appMock: {
      isPackaged: true,
      commandLine,
      disableHardwareAcceleration: vi.fn(),
      getPath: vi.fn(() => '/tmp/orca-profile')
    }
  }
})

vi.mock('electron', () => ({ app: appMock }))
vi.mock('./linux-display/single-i915-gpu', () => ({ hasSingleI915Gpu: () => false }))

import { configureOrcaUserDataPathEnv, enableMainProcessGpuFeatures } from './configure-process'
import { ensureVirtualDisplayForHeadlessServe } from './linux-display/ensure-virtual-display'
import { dropE2eSpawnLogOutsideE2e } from './testing/e2e-spawn-log-env'
import { removeWin32OpenSshPosixFdStateEnv } from '../../shared/shell/launch/win32-openssh-posix-fd-state-env'

const ORIGINAL_PLATFORM = process.platform
const ORIGINAL_ARGV = process.argv
const ENV_KEYS = [
  'DISPLAY',
  'XAUTHORITY',
  'ORCA_DISABLE_GPU',
  'ORCA_SERVE_GPU',
  'ORCA_E2E_SPAWN_LOG',
  'ORCA_E2E_USER_DATA_DIR',
  'ORCA_SERVE_USER_DATA_PATH',
  'ORCA_USER_DATA_PATH',
  'ORCA_RUNTIME_SOURCE_ID',
  'ORCA_RUNTIME_SOURCE_INCARNATION',
  'ORCA_RUNTIME_SOURCE_PROFILE_PATH',
  'WAYLAND_DISPLAY',
  'XDG_SESSION_TYPE'
] as const
const ORIGINAL_ENV = new Map(ENV_KEYS.map((key) => [key, process.env[key]]))

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function switchWasAppended(name: string): boolean {
  return appMock.commandLine.appendSwitch.mock.calls.some(([switchName]) => switchName === name)
}

describe('enableMainProcessGpuFeatures Linux policy', () => {
  beforeEach(() => {
    switches.clear()
    appMock.commandLine.hasSwitch.mockClear()
    appMock.commandLine.appendSwitch.mockReset()
    appMock.commandLine.appendSwitch.mockImplementation((name: string, value?: string) => {
      switches.set(name, value ?? '')
    })
    appMock.commandLine.getSwitchValue.mockClear()
    appMock.disableHardwareAcceleration.mockReset()
    process.argv = ORIGINAL_ARGV
    for (const key of ENV_KEYS) {
      delete process.env[key]
    }
  })

  afterEach(() => {
    setPlatform(ORIGINAL_PLATFORM)
    process.argv = ORIGINAL_ARGV
    for (const [key, value] of ORIGINAL_ENV) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  it('leaves GPU enabled for a Linux serve sidecar launched with --user-data-dir', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
    expect(switchWasAppended('max-active-webgl-contexts')).toBe(true)
  })

  it('honors ORCA_SERVE_GPU=1 in Linux serve even with an isolated E2E profile env', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_E2E_USER_DATA_DIR = '/tmp/e2e-profile'

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
  })

  it('keeps the GPU sandbox enabled for default Linux serve on Wayland', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve']
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
    expect(switchWasAppended('disable-gpu-sandbox')).toBe(false)
  })

  it('keeps the GPU sandbox enabled when ORCA_SERVE_GPU=1 is set on Wayland', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'
    process.env.ORCA_SERVE_GPU = '1'

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
    expect(switchWasAppended('disable-gpu-sandbox')).toBe(false)
  })

  it('still disables the GPU sandbox for non-serve desktop Wayland without single i915', () => {
    setPlatform('linux')
    process.argv = ['orca-ide']
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'

    enableMainProcessGpuFeatures()

    expect(switchWasAppended('disable-gpu-sandbox')).toBe(true)
  })

  it('keeps ORCA_DISABLE_GPU=1 as an explicit opt-out in Linux serve', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_DISABLE_GPU = '1'

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(switchWasAppended('disable-gpu')).toBe(true)
  })

  it('keeps --disable-gpu as an explicit opt-out in Linux serve', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--disable-gpu']

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(switchWasAppended('disable-gpu')).toBe(true)
  })

  it('still disables GPU for non-serve Linux E2E isolated profiles', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--user-data-dir=/tmp/e2e-profile']
    process.env.ORCA_E2E_USER_DATA_DIR = '/tmp/e2e-profile'

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(switchWasAppended('disable-gpu')).toBe(true)
  })

  it('does not treat --user-data-dir alone as an E2E GPU opt-out on desktop Linux', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--user-data-dir=/tmp/isolated-profile']

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
  })

  it('preserves ORCA_SERVE_GPU=1 through configureOrcaUserDataPathEnv into enableMainProcessGpuFeatures', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_USER_DATA_PATH = '/tmp/stale-profile'
    process.env.ORCA_RUNTIME_SOURCE_ID = 'source-id'
    process.env.ORCA_RUNTIME_SOURCE_INCARNATION = 'incarnation'
    process.env.ORCA_RUNTIME_SOURCE_PROFILE_PATH = '/tmp/parent-profile'

    configureOrcaUserDataPathEnv()

    expect(process.env.ORCA_USER_DATA_PATH).toBe('/tmp/orca-profile')
    expect(process.env.ORCA_RUNTIME_SOURCE_ID).toBeUndefined()
    expect(process.env.ORCA_RUNTIME_SOURCE_INCARNATION).toBeUndefined()
    expect(process.env.ORCA_RUNTIME_SOURCE_PROFILE_PATH).toBeUndefined()
    expect(process.env.ORCA_SERVE_GPU).toBe('1')

    enableMainProcessGpuFeatures()

    expect(process.env.ORCA_SERVE_GPU).toBe('1')
    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switchWasAppended('disable-gpu')).toBe(false)
    expect(switchWasAppended('disable-gpu-sandbox')).toBe(false)
    expect(switchWasAppended('max-active-webgl-contexts')).toBe(true)
  })

  it('preserves ORCA_DISABLE_GPU=1 through configureOrcaUserDataPathEnv so enableMainProcessGpuFeatures disables GPU', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve']
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_DISABLE_GPU = '1'
    process.env.ORCA_RUNTIME_SOURCE_ID = 'source-id'
    process.env.ORCA_RUNTIME_SOURCE_INCARNATION = 'incarnation'

    configureOrcaUserDataPathEnv()

    expect(process.env.ORCA_RUNTIME_SOURCE_ID).toBeUndefined()
    expect(process.env.ORCA_RUNTIME_SOURCE_INCARNATION).toBeUndefined()
    expect(process.env.ORCA_SERVE_GPU).toBe('1')
    expect(process.env.ORCA_DISABLE_GPU).toBe('1')

    enableMainProcessGpuFeatures()

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(switchWasAppended('disable-gpu')).toBe(true)
  })

  it('preserves Linux serve SwiftShader flags when enableMainProcessGpuFeatures runs before ensureVirtualDisplayForHeadlessServe', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.DISPLAY = '127.0.0.1:0'
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'

    enableMainProcessGpuFeatures()
    const displayAvailable = ensureVirtualDisplayForHeadlessServe({ isServeMode: true })

    expect(displayAvailable).toBe(true)
    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switches.get('max-active-webgl-contexts')).toBe('128')
    expect(switches.has('disable-gpu-sandbox')).toBe(false)
    expect(switches.has('disable-gpu')).toBe(false)
    expect(switches.has('disable-dev-shm-usage')).toBe(true)
    expect(switches.has('enable-unsafe-swiftshader')).toBe(true)
    expect(switches.get('use-gl')).toBe('angle')
    expect(switches.get('use-angle')).toBe('swiftshader')
    expect(process.env.WAYLAND_DISPLAY).toBe('wayland-0')
    expect(process.env.XDG_SESSION_TYPE).toBe('wayland')
  })

  it('preserves ORCA_SERVE_GPU=1 hardware path across enableMainProcessGpuFeatures then ensureVirtualDisplayForHeadlessServe', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.DISPLAY = '127.0.0.1:0'
    process.env.ORCA_SERVE_GPU = '1'

    enableMainProcessGpuFeatures()
    const displayAvailable = ensureVirtualDisplayForHeadlessServe({ isServeMode: true })

    expect(displayAvailable).toBe(true)
    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switches.has('disable-gpu')).toBe(false)
    expect(switches.has('enable-unsafe-swiftshader')).toBe(true)
    expect(switches.has('use-gl')).toBe(false)
    expect(switches.has('use-angle')).toBe(false)
    expect(process.env.ORCA_SERVE_GPU).toBe('1')
  })

  it('keeps GPU disabled when enableMainProcessGpuFeatures opts out before ensureVirtualDisplayForHeadlessServe', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.DISPLAY = '127.0.0.1:0'
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_DISABLE_GPU = '1'

    enableMainProcessGpuFeatures()
    const displayAvailable = ensureVirtualDisplayForHeadlessServe({ isServeMode: true })

    expect(displayAvailable).toBe(true)
    expect(appMock.disableHardwareAcceleration).toHaveBeenCalled()
    expect(switches.has('disable-gpu')).toBe(true)
    expect(switches.has('enable-unsafe-swiftshader')).toBe(false)
    expect(switches.has('use-gl')).toBe(false)
    expect(switches.has('use-angle')).toBe(false)
    expect(process.env.ORCA_DISABLE_GPU).toBe('1')
  })

  it('preserves ORCA_SERVE_GPU=1 through full main-entry env sanitization (including configureOrcaUserDataPathEnv / stampRuntimeSourceEnv) into GPU and virtual-display init', () => {
    setPlatform('linux')
    process.argv = ['orca-ide', '--serve', '--user-data-dir=/tmp/orcad-browser-profile']
    process.env.DISPLAY = '127.0.0.1:0'
    process.env.WAYLAND_DISPLAY = 'wayland-0'
    process.env.XDG_SESSION_TYPE = 'wayland'
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_E2E_SPAWN_LOG = '/tmp/stale-e2e-spawn.log'
    process.env.ORCA_SERVE_USER_DATA_PATH = '/tmp/orca-profile'
    process.env.ORCA_USER_DATA_PATH = '/tmp/stale-profile'
    process.env.ORCA_RUNTIME_SOURCE_ID = 'source-id'
    process.env.ORCA_RUNTIME_SOURCE_INCARNATION = 'incarnation'
    process.env.ORCA_RUNTIME_SOURCE_PROFILE_PATH = '/tmp/parent-profile'

    dropE2eSpawnLogOutsideE2e()
    removeWin32OpenSshPosixFdStateEnv(process.env)
    // Runs unmocked checkServeUserDataPath + stampRuntimeSourceEnv(process.env, null) (minified hd() / o.In(process.env, null) in #76278).
    configureOrcaUserDataPathEnv()

    expect(process.env.ORCA_E2E_SPAWN_LOG).toBeUndefined()
    expect(process.env.ORCA_SERVE_USER_DATA_PATH).toBeUndefined()
    expect(process.env.ORCA_USER_DATA_PATH).toBe('/tmp/orca-profile')
    expect(process.env.ORCA_RUNTIME_SOURCE_ID).toBeUndefined()
    expect(process.env.ORCA_RUNTIME_SOURCE_INCARNATION).toBeUndefined()
    expect(process.env.ORCA_RUNTIME_SOURCE_PROFILE_PATH).toBeUndefined()
    expect(process.env.ORCA_SERVE_GPU).toBe('1')

    enableMainProcessGpuFeatures()
    expect(process.env.ORCA_SERVE_GPU).toBe('1')

    const displayAvailable = ensureVirtualDisplayForHeadlessServe({ isServeMode: true })

    expect(displayAvailable).toBe(true)
    expect(process.env.ORCA_SERVE_GPU).toBe('1')
    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(switches.get('max-active-webgl-contexts')).toBe('128')
    expect(switches.has('disable-gpu')).toBe(false)
    expect(switches.has('disable-gpu-sandbox')).toBe(false)
    expect(switches.has('disable-dev-shm-usage')).toBe(true)
    expect(switches.has('enable-unsafe-swiftshader')).toBe(true)
    expect(switches.has('use-gl')).toBe(false)
    expect(switches.has('use-angle')).toBe(false)
  })
})
