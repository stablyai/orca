import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SpeechModelState } from '#shared/speech/speech-types'
import { ModelManager } from './model-manager'
import { SttService } from './stt-service'
import { spawnSttWorkerWithCpuFallback } from './stt-worker-cpu-fallback'
import { SttWorkerChildProcess } from './stt-worker-process'

// Hosts without the native speech package would refuse to start any process.
vi.mock('./stt-worker-paths', () => ({
  LOCAL_SPEECH_UNAVAILABLE_ERROR: 'unavailable',
  getSpeechEngineModulesDir: () => 'speech-modules',
  hasLocalSpeechRecognizer: () => true
}))

const MODEL = 'parakeet-tdt-0.6b-v3-int8'

class InstalledModels extends ModelManager {
  override async getModelState(id: string): Promise<SpeechModelState> {
    return { id, status: 'ready' }
  }
  override async downloadModel(): Promise<void> {}
}

let modelsDir: string
let children: { cpuOnly: boolean; process: SttWorkerChildProcess; killed: boolean }[]
let spawned: PromiseWithResolvers<void>
let gpuMarkedFailed: boolean
let service: SttService

beforeEach(() => {
  modelsDir = mkdtempSync(join(tmpdir(), 'orca-speech-'))
  children = []
  spawned = Promise.withResolvers<void>()
  gpuMarkedFailed = false
  const spawn = ({ cpuOnly }: { cpuOnly: boolean }): SttWorkerChildProcess => {
    const child = {
      cpuOnly,
      killed: false,
      process: new SttWorkerChildProcess({
        send: () => undefined,
        kill: () => {
          child.killed = true
          child.process.receiveExit(0)
        }
      })
    }
    children.push(child)
    spawned.resolve()
    return child.process
  }
  const models = new InstalledModels(modelsDir, () => {
    throw new Error('Unexpected download')
  })
  service = new SttService(models, () =>
    spawnSttWorkerWithCpuFallback(spawn, {
      allowGpu: () => true,
      markGpuFailed: () => {
        gpuMarkedFailed = true
      }
    })
  )
})

afterEach(() => {
  rmSync(modelsDir, { recursive: true, force: true })
})

async function expectNoSpeechProcess(): Promise<void> {
  await service.prewarm(MODEL)
  await expect(service.startDictation(MODEL, () => undefined)).rejects.toThrow()
  expect(children.map(({ cpuOnly, killed }) => ({ cpuOnly, killed }))).toEqual([
    { cpuOnly: false, killed: true }
  ])
  expect(gpuMarkedFailed).toBe(false)
}

it('quitting while the model loads ends the process without a CPU retry', async () => {
  const prewarm = service.prewarm(MODEL)
  await spawned.promise
  await service.shutDown()
  await prewarm
  await expectNoSpeechProcess()
})

it('quitting during a dictation ends the process and leaves no session to wait on', async () => {
  const started = service.startDictation(MODEL, () => undefined)
  await spawned.promise
  children[0].process.receiveMessage({ type: 'ready' })
  await started
  service.feedAudio(new Float32Array(1600), 16_000)
  await service.shutDown()
  await service.stopDictation()
  await expectNoSpeechProcess()
})

it.runIf(process.platform === 'linux' || process.platform === 'win32')(
  'cold discovery bypasses the synchronous recognition policy and shutdown waits for exit',
  async () => {
    const models = new InstalledModels(modelsDir, () => {
      throw new Error('Unexpected download')
    })
    let exited = false
    const probe = new SttWorkerChildProcess({
      send: () => {
        probe.receiveMessage({
          type: 'backends',
          devices: [{ deviceType: 'gpu', name: 'Vulkan0', description: 'Discrete graphics' }]
        })
      },
      kill: () => {
        setImmediate(() => {
          exited = true
          probe.receiveExit(0)
        })
      }
    })
    const raw = () => probe
    const cold = new SttService(
      models,
      () =>
        spawnSttWorkerWithCpuFallback(raw, {
          allowGpu: () => {
            throw new Error('Discovery must not read the synchronous failure marker')
          },
          markGpuFailed: () => {}
        }),
      raw
    )
    expect(await cold.hasSpeechGpu('speech-modules')).toBe(true)
    expect(exited).toBe(false)
    await cold.shutDown()
    expect(exited).toBe(true)
  }
)
