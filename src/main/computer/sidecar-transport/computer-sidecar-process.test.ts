import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { forkProcess, spawnProcess, runtime } = vi.hoisted(() => ({
  forkProcess: vi.fn(),
  spawnProcess: vi.fn(),
  runtime: { path: '', isPackaged: true }
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('@orca/process-host/fork-process', () => ({ forkProcess }))
vi.mock('node:fs/promises', () => ({ access: vi.fn(async () => undefined) }))
vi.mock('../../../shared/runtime/desktop-bun-aot-runtime', () => ({
  desktopAppResourcesPathEnv: () => ({}),
  resolveDesktopBunAotRuntimePath: () => runtime.path,
  resolveStagedHelperBunAotRuntimePath: () => runtime.path
}))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ isPackaged: () => runtime.isPackaged })
}))
vi.mock('../macos-native/macos-native-provider-paths', () => ({
  macOSComputerUseAppCandidates: () => [HELPER_APP]
}))
vi.mock('../../../shared/runtime/bun-compiled-executable', () => ({
  isBunAotExecutable: () => false,
  isBunStandaloneRuntime: () => false
}))

import { ComputerSidecarProcess } from './computer-sidecar-process'

const ENTRY_PATH = '/app/out/main/computer-sidecar.js'
const RESOURCES = '/Applications/Orca.app/Contents/Resources'
const HELPER_APP = `${RESOURCES}/Orca Computer Use.app`
const BUNDLED_RUNTIME = join(RESOURCES, 'runtime', 'bun-aot', 'orca-runtime')
const PEER_REFUSED = {
  code: 'permission_denied',
  message: 'computer-use agent peer is not authorized'
}
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function answeringChild(error?: { code: string; message: string }): EventEmitter {
  const child = Object.assign(new EventEmitter(), {
    killed: false,
    kill: vi.fn(),
    send: (request: { id: number }, callback: (error: Error | null) => void) => {
      callback(null)
      queueMicrotask(() =>
        child.emit(
          'message',
          error ? { id: request.id, ok: false, error } : { id: request.id, ok: true, result: null }
        )
      )
      return true
    }
  })
  return child
}

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

describe('ComputerSidecarProcess runtime selection', () => {
  let sidecar: ComputerSidecarProcess | null = null

  beforeEach(() => {
    runtime.path = BUNDLED_RUNTIME
    runtime.isPackaged = true
    Object.defineProperty(process, 'resourcesPath', { value: RESOURCES, configurable: true })
    forkProcess.mockImplementation(() => answeringChild())
    spawnProcess.mockImplementation(() => answeringChild())
  })

  afterEach(() => {
    sidecar?.shutdown()
    sidecar = null
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    Reflect.deleteProperty(process, 'resourcesPath')
    vi.clearAllMocks()
  })

  it('runs the bundled runtime on darwin and tells it where the helper app is', async () => {
    setPlatform('darwin')
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(forkProcess).not.toHaveBeenCalled()
    expect(spawnProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        program: BUNDLED_RUNTIME,
        args: ['--orca-internal-child', 'computer-sidecar'],
        env: expect.objectContaining({ ORCA_COMPUTER_MACOS_HELPER_APP_PATH: HELPER_APP })
      })
    )
  })

  it('never offers the unsigned downloaded runtime to a release helper', async () => {
    setPlatform('darwin')
    runtime.path = '/Users/me/Library/Application Support/orca/runtime/bun-aot/1.0.0/orca-runtime'
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(spawnProcess).not.toHaveBeenCalled()
    expect(forkProcess).toHaveBeenCalledWith(expect.objectContaining({ modulePath: ENTRY_PATH }))
  })

  it('moves to the Electron sidecar for good when the helper refuses the Bun peer', async () => {
    setPlatform('darwin')
    spawnProcess.mockImplementation(() => answeringChild(PEER_REFUSED))
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await Promise.all([sidecar.call('click', {}), sidecar.call('click', {})])

    expect(spawnProcess).toHaveBeenCalledTimes(1)
    expect(forkProcess).toHaveBeenCalledTimes(1)
  })

  it('does not resend an action that failed for any other reason', async () => {
    setPlatform('darwin')
    spawnProcess.mockImplementation(() =>
      answeringChild({ code: 'permission_denied', message: 'Accessibility is not granted' })
    )
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await expect(sidecar.call('click', {})).rejects.toThrow('Accessibility is not granted')
    expect(forkProcess).not.toHaveBeenCalled()
  })

  it('runs the Bun AOT runtime off darwin', async () => {
    setPlatform('linux')
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(forkProcess).not.toHaveBeenCalled()
    expect(spawnProcess).toHaveBeenCalledWith(expect.objectContaining({ program: BUNDLED_RUNTIME }))
  })
})
