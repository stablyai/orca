import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock, readFileSyncMock, rmSyncMock, statSyncMock, appMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  rmSyncMock: vi.fn(),
  statSyncMock: vi.fn(),
  appMock: {
    disableHardwareAcceleration: vi.fn(),
    commandLine: {
      appendSwitch: vi.fn(),
      getSwitchValue: vi.fn(() => ''),
      hasSwitch: vi.fn((_name: string) => false)
    },
    once: vi.fn()
  }
}))

vi.mock('node:child_process', () => ({ spawn: spawnMock }))
vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => false),
  readFileSync: readFileSyncMock,
  rmSync: rmSyncMock,
  statSync: statSyncMock
}))
vi.mock('electron', () => ({ app: appMock }))

import { ensureVirtualDisplayForHeadlessServe, stopVirtualDisplay } from './ensure-virtual-display'

const OWN_UID = 1000
const ORIGINAL_PLATFORM = process.platform
const ORIGINAL_GETUID = Object.getOwnPropertyDescriptor(process, 'getuid')
const ORIGINAL_DISPLAY = process.env.DISPLAY
const ORIGINAL_ARGV = process.argv

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  Object.defineProperty(process, 'getuid', {
    value: () => OWN_UID,
    configurable: true,
    writable: true
  })
}

function mockLiveXDisplay(pid = 4321): void {
  statSyncMock.mockReturnValue({ isSocket: () => true, uid: OWN_UID })
  readFileSyncMock.mockReturnValue(`${pid}\n`)
  vi.spyOn(process, 'kill').mockReturnValue(true)
}

function appendedSwitch(name: string): unknown[] | undefined {
  return appMock.commandLine.appendSwitch.mock.calls.find(([switchName]) => switchName === name)
}

describe('ensureVirtualDisplayForHeadlessServe GPU flags', () => {
  beforeEach(() => {
    spawnMock.mockReset()
    readFileSyncMock.mockReset()
    rmSyncMock.mockReset()
    statSyncMock.mockReset()
    appMock.disableHardwareAcceleration.mockReset()
    appMock.commandLine.appendSwitch.mockReset()
    appMock.commandLine.getSwitchValue.mockReset().mockReturnValue('')
    appMock.commandLine.hasSwitch.mockReset().mockReturnValue(false)
    appMock.once.mockReset()
    process.argv = ORIGINAL_ARGV
    delete process.env.DISPLAY
    delete process.env.ORCA_SERVE_GPU
    delete process.env.ORCA_DISABLE_GPU
  })

  afterEach(() => {
    stopVirtualDisplay()
    vi.restoreAllMocks()
    setPlatform(ORIGINAL_PLATFORM)
    if (ORIGINAL_GETUID) {
      Object.defineProperty(process, 'getuid', ORIGINAL_GETUID)
    } else {
      Reflect.deleteProperty(process, 'getuid')
    }
    if (ORIGINAL_DISPLAY === undefined) {
      delete process.env.DISPLAY
    } else {
      process.env.DISPLAY = ORIGINAL_DISPLAY
    }
    delete process.env.ORCA_SERVE_GPU
    delete process.env.ORCA_DISABLE_GPU
    process.argv = ORIGINAL_ARGV
  })

  it('keeps software WebGL available by default on Linux serve', () => {
    setPlatform('linux')
    process.env.DISPLAY = ':0'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('disable-dev-shm-usage')
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('enable-unsafe-swiftshader')
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('use-gl', 'angle')
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('use-angle', 'swiftshader')
    expect(appendedSwitch('disable-gpu')).toBeUndefined()
  })

  it('keeps hardware acceleration when ORCA_SERVE_GPU=1 opts in', () => {
    setPlatform('linux')
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('disable-dev-shm-usage')
    expect(appMock.commandLine.appendSwitch).toHaveBeenCalledWith('enable-unsafe-swiftshader')
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
    expect(appendedSwitch('disable-gpu')).toBeUndefined()
  })

  it('lets ORCA_DISABLE_GPU=1 opt out even when ORCA_SERVE_GPU=1 is set', () => {
    setPlatform('linux')
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    process.env.ORCA_DISABLE_GPU = '1'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(appendedSwitch('disable-gpu')).toBeDefined()
    expect(appendedSwitch('enable-unsafe-swiftshader')).toBeUndefined()
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
  })

  it('lets --disable-gpu opt out even when ORCA_SERVE_GPU=1 is set', () => {
    setPlatform('linux')
    process.argv = [...ORIGINAL_ARGV, '--disable-gpu']
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(appendedSwitch('disable-gpu')).toBeUndefined()
    expect(appendedSwitch('enable-unsafe-swiftshader')).toBeUndefined()
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
  })

  it('keeps WebGL off when disable-gpu-sandbox is already set', () => {
    setPlatform('linux')
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    appMock.commandLine.hasSwitch.mockImplementation((name) => name === 'disable-gpu-sandbox')
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(appendedSwitch('disable-gpu')).toBeDefined()
    expect(appendedSwitch('enable-unsafe-swiftshader')).toBeUndefined()
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
  })

  it('keeps WebGL off when --no-sandbox is set', () => {
    setPlatform('linux')
    process.argv = [...ORIGINAL_ARGV, '--no-sandbox']
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(appendedSwitch('disable-gpu')).toBeDefined()
    expect(appendedSwitch('enable-unsafe-swiftshader')).toBeUndefined()
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
  })

  it('keeps WebGL off when --in-process-gpu is set', () => {
    setPlatform('linux')
    process.argv = [...ORIGINAL_ARGV, '--in-process-gpu']
    process.env.DISPLAY = ':0'
    process.env.ORCA_SERVE_GPU = '1'
    mockLiveXDisplay()

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).toHaveBeenCalledOnce()
    expect(appendedSwitch('disable-gpu')).toBeDefined()
    expect(appendedSwitch('enable-unsafe-swiftshader')).toBeUndefined()
    expect(appendedSwitch('use-gl')).toBeUndefined()
    expect(appendedSwitch('use-angle')).toBeUndefined()
  })

  it('leaves non-Linux serve unchanged', () => {
    setPlatform('darwin')

    expect(ensureVirtualDisplayForHeadlessServe({ isServeMode: true })).toBe(true)

    expect(appMock.disableHardwareAcceleration).not.toHaveBeenCalled()
    expect(appMock.commandLine.appendSwitch).not.toHaveBeenCalled()
  })
})
