import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { accessFile, forkProcess, spawnProcess, runtime } = vi.hoisted(() => ({
  accessFile: vi.fn(async (): Promise<void> => undefined),
  forkProcess: vi.fn(),
  spawnProcess: vi.fn(),
  runtime: { path: '', isPackaged: true }
}))

vi.mock('@orca/process-host', () => ({ spawnProcess }))
vi.mock('@orca/process-host/fork-process', () => ({ forkProcess }))
vi.mock('node:fs/promises', () => ({ access: accessFile }))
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

import type { ComputerBatchResult } from '../../../shared/computer/computer-batch-types'
import { runOverseenComputerBatch, stopComputerBatchRun } from '../batch/computer-batch-oversight'
import { ComputerSidecarProcess } from './computer-sidecar-process'

const ENTRY_PATH = '/app/out/main/computer-sidecar.js'
const RESOURCES = '/Applications/Orca.app/Contents/Resources'
const HELPER_APP = `${RESOURCES}/Orca Computer Use.app`
const BUNDLED_RUNTIME = join(RESOURCES, 'runtime', 'bun-aot', 'orca-runtime')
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

  it('never offers the unsigned downloaded runtime to a release helper', async () => {
    setPlatform('darwin')
    runtime.path = '/Users/me/Library/Application Support/orca/runtime/bun-aot/1.0.0/orca-runtime'
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    await sidecar.call('capabilities', {})

    expect(spawnProcess).not.toHaveBeenCalled()
    expect(forkProcess).toHaveBeenCalledWith(expect.objectContaining({ modulePath: ENTRY_PATH }))
  })

  it('does not send a batch that was stopped while the sidecar was starting', async () => {
    setPlatform('linux')
    runtime.path = ''
    let finishStartup = (): void => {}
    accessFile.mockImplementationOnce(() => new Promise((resolve) => (finishStartup = resolve)))
    const started = new ComputerSidecarProcess(ENTRY_PATH)
    sidecar = started
    const sent: string[] = []

    const running = runOverseenComputerBatch(
      { runId: 'run-1', steps: [{ do: 'key', combo: 'Return' }] },
      async (batch, admit) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake child answers null; only whether the batch was sent matters here.
        const reply = (await started.call('runSteps', batch, {
          beforeSend: admit
        })) as ComputerBatchResult
        sent.push('runSteps')
        return reply
      }
    )
    await vi.waitFor(() => expect(accessFile).toHaveBeenCalled())
    // No child yet, so the helper cannot be told; the stop has to hold from the record alone.
    const stopped = await stopComputerBatchRun('run-1', async () => started.callStop({}) !== null)
    finishStartup()

    expect(stopped).toBe(true)
    expect((await running).interrupted).toBe('user_stop')
    expect(sent).toEqual([])
  })

  it('does not send an action that its admission refuses after waiting', async () => {
    setPlatform('darwin')
    const sent: unknown[] = []
    spawnProcess.mockImplementation(() => {
      const child = answeringChild()
      const answer = Reflect.get(child, 'send')
      return Object.assign(child, {
        send: (request: { id: number }, callback: (error: Error | null) => void) => {
          sent.push(request)
          return answer(request, callback)
        }
      })
    })
    sidecar = new ComputerSidecarProcess(ENTRY_PATH)

    const refused = sidecar.call(
      'click',
      {},
      {
        admit: async () => {
          await new Promise((resolve) => setImmediate(resolve))
          throw new Error('asking the user')
        }
      }
    )

    await expect(refused).rejects.toThrow('asking the user')
    expect(sent).toEqual([])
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
})
