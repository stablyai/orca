import { describe, expect, it, vi } from 'vitest'
import { SttWorkerChildProcess } from './stt-worker-process'
import { createSpeechGpuDetector, hasHardwareGpu, probeSpeechGpu } from './stt-service'

describe('speech backend detection', () => {
  it('checks device type and both adapter labels', () => {
    const gpu = { deviceType: 'gpu', name: 'Vulkan0', description: 'Discrete graphics' }
    for (const label of ['LLVMpipe', 'lavapipe', 'SwiftShader', 'Microsoft Basic Render Driver']) {
      expect(hasHardwareGpu([{ ...gpu, name: label }])).toBe(false)
      expect(hasHardwareGpu([{ ...gpu, description: label }])).toBe(false)
    }
    const cpu = { ...gpu, deviceType: 'cpu' }
    expect(hasHardwareGpu([cpu])).toBe(false)
    expect(hasHardwareGpu([cpu, gpu])).toBe(true)
    expect(hasHardwareGpu([{ ...gpu, deviceType: 'igpu' }])).toBe(true)
    expect(hasHardwareGpu([])).toBe(false)
  })

  it('uses the shipped Mac backend and respects a blocked policy', async () => {
    const probe = async () => false
    const metal = createSpeechGpuDetector(probe, { platform: 'darwin', arch: 'arm64' })
    expect(await metal(false)).toBe(false)
    expect(await metal(true)).toBe(true)
    const intel = createSpeechGpuDetector(async () => true, { platform: 'darwin', arch: 'x64' })
    expect(await intel(true)).toBe(false)
  })

  it('shares a pending probe but a later GPU failure overrides its result', async () => {
    const pending = Promise.withResolvers<boolean>()
    const detect = createSpeechGpuDetector(() => pending.promise, {
      platform: 'linux',
      arch: 'x64'
    })
    expect(await detect(false)).toBe(false)
    const first = detect(true)
    expect(detect(true)).toBe(first)
    pending.resolve(true)
    expect(await first).toBe(true)
    expect(await detect(false)).toBe(false)
    expect(detect(true)).toBe(first)
  })

  it('releases the isolated child when native discovery stalls', async () => {
    vi.useFakeTimers()
    try {
      let running = true
      const worker = new SttWorkerChildProcess({
        send: () => {},
        kill: () => {
          running = false
          worker.receiveExit(null)
        }
      })
      const pending = probeSpeechGpu(() => worker, 'modules')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await pending.result).toBe(false)
      expect(running).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops pending discovery at service shutdown', async () => {
    const shutdown = new AbortController()
    const worker = new SttWorkerChildProcess({
      send: () => {},
      kill: () => {
        worker.receiveExit(null)
      }
    })
    const { result, exit } = probeSpeechGpu(() => worker, 'modules', shutdown.signal)
    shutdown.abort()
    expect(await result).toBe(false)
    expect(await exit).toBe(1)
    expect(worker.listenerCount('message')).toBe(0)
  })

  it('treats a child crash before the response as CPU only', async () => {
    const worker = new SttWorkerChildProcess({
      send: () => {
        worker.receiveExit(1)
      },
      kill: () => {}
    })
    expect(await probeSpeechGpu(() => worker, 'modules').result).toBe(false)
  })

  it('falls back to CPU if backend discovery fails', async () => {
    const detect = createSpeechGpuDetector(
      async () => {
        throw new Error('driver unavailable')
      },
      { platform: 'win32', arch: 'x64' }
    )
    expect(await detect(true)).toBe(false)
  })
})
