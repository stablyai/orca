import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { forkProcess, spawnProcess } = vi.hoisted(() => ({
  forkProcess: vi.fn(),
  spawnProcess: vi.fn()
}))

vi.mock('@topo/process-host', () => ({ spawnProcess }))
vi.mock('@topo/process-host/fork-process', () => ({ forkProcess }))
vi.mock('node:fs/promises', () => ({ access: vi.fn(async () => undefined) }))
vi.mock('../../../shared/runtime/desktop-bun-aot-runtime', () => ({
  desktopAppResourcesPathEnv: () => ({}),
  resolveDesktopBunAotRuntimePath: () => '/runtime/topo-runtime'
}))
vi.mock('../../../shared/runtime/bun-compiled-executable', () => ({
  isBunAotExecutable: () => false,
  isBunStandaloneRuntime: () => false
}))

import { ComputerSidecarProcess } from './computer-sidecar-process'

const ENTRY_PATH = '/app/out/main/computer-sidecar.js'
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function answeringChild(): EventEmitter {
  const child = Object.assign(new EventEmitter(), {
    killed: false,
    kill: vi.fn(),
    send: (request: { id: number }, callback: (error: Error | null) => void) => {
      callback(null)
      queueMicrotask(() => child.emit('message', { id: request.id, ok: true, result: null }))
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
    forkProcess.mockImplementation(answeringChild)
    spawnProcess.mockImplementation(answeringChild)
  })

  afterEach(() => {
    sidecar?.shutdown()
    sidecar = null
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    vi.clearAllMocks()
  })

  it('forks computer-sidecar.js on darwin even when the Bun AOT runtime is enabled', async () => {
    setPlatform('darwin')
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(spawnProcess).not.toHaveBeenCalled()
    expect(forkProcess).toHaveBeenCalledWith(expect.objectContaining({ modulePath: ENTRY_PATH }))
  })

  it('runs the Bun AOT runtime off darwin', async () => {
    setPlatform('linux')
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(forkProcess).not.toHaveBeenCalled()
    expect(spawnProcess).toHaveBeenCalledWith(
      expect.objectContaining({ program: '/runtime/topo-runtime' })
    )
  })
})
