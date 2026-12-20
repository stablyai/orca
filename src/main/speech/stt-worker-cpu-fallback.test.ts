import { describe, expect, it } from 'vitest'
import { VadPauseSegmenter } from './stt-vad-pause-segmenter'
import { spawnSttWorkerWithCpuFallback } from './stt-worker-cpu-fallback'
import { SttWorkerChildProcess, type SttWorkerRequest } from './stt-worker-process'

const INIT: Extract<SttWorkerRequest, { type: 'init' }> = {
  type: 'init',
  speechModulesDir: '/modules',
  modelDir: '/models/sense-voice',
  files: ['model.gguf'],
  sampleRate: 16_000
}

function createFakeChild() {
  const sent: SttWorkerRequest[] = []
  let killed = false
  const process = new SttWorkerChildProcess({
    send(message) {
      sent.push(message)
    },
    kill() {
      killed = true
      process.receiveExit(0)
    }
  })
  return {
    process,
    sent,
    get killed() {
      return killed
    }
  }
}

describe('STT empty-transcript GPU fallback', () => {
  it('probes only the empty span on CPU and promotes CPU while persisting failure once that span decodes words', () => {
    const children: { cpuOnly: boolean; child: ReturnType<typeof createFakeChild> }[] = []
    let gpuFailed = false
    const worker = spawnSttWorkerWithCpuFallback(
      ({ cpuOnly }) => {
        const child = createFakeChild()
        children.push({ cpuOnly, child })
        return child.process
      },
      {
        allowGpu: () => !gpuFailed,
        markGpuFailed: () => {
          gpuFailed = true
        }
      }
    )

    const events: unknown[] = []
    worker.on('message', (event) => events.push(event))

    const span1 = new Float32Array(16_000).fill(0.25)
    const span2 = new Float32Array(8_000).fill(0.5)
    worker.postMessage(INIT)
    children[0].child.process.receiveMessage({ type: 'ready' })
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: ['Orca'] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: span1, sampleRate: 16_000 })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: span2, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // Vulkan finishes span1 with empty text while span2 is still queued.
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 16_000,
      speech: true
    })
    children[0].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(children[0].child.killed).toBe(false)
    expect(children.map((entry) => entry.cpuOnly)).toEqual([false, true])
    expect(gpuFailed).toBe(false)
    expect(events).toEqual([{ type: 'ready' }])
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 's1', vocabulary: ['Orca'] },
      { type: 'feed', streamId: 's1', samples: span1, sampleRate: 16_000 },
      { type: 'stop', streamId: 's1' }
    ])

    // CPU probe decodes span1; worker promotes the CPU child and replays only span2.
    children[1].child.process.receiveMessage({ type: 'ready' })
    expect(gpuFailed).toBe(false)
    children[1].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: 'hello world',
      samples: 16_000,
      speech: true
    })
    expect(gpuFailed).toBe(true)
    expect(children[0].child.killed).toBe(false)
    children[1].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(children[0].child.killed).toBe(true)
    expect(children[1].child.killed).toBe(false)
    expect(children[1].child.sent.slice(4)).toEqual([
      { type: 'open', streamId: 's1', vocabulary: ['Orca'] },
      { type: 'feed', streamId: 's1', samples: span2, sampleRate: 16_000 },
      { type: 'stop', streamId: 's1' }
    ])

    children[1].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: 'next phrase',
      samples: 8_000,
      speech: true
    })
    children[1].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'hello world' },
      { type: 'final', streamId: 's1', text: 'next phrase' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('keeps the GPU worker active and unflagged when a noise span precedes real speech', () => {
    const children: { cpuOnly: boolean; child: ReturnType<typeof createFakeChild> }[] = []
    let gpuFailed = false
    const worker = spawnSttWorkerWithCpuFallback(
      ({ cpuOnly }) => {
        const child = createFakeChild()
        children.push({ cpuOnly, child })
        return child.process
      },
      {
        allowGpu: () => !gpuFailed,
        markGpuFailed: () => {
          gpuFailed = true
        }
      }
    )

    const events: unknown[] = []
    worker.on('message', (event) => events.push(event))

    const noise = new Float32Array(8_000).fill(0.1)
    const speech = new Float32Array(8_000).fill(0.8)
    const combined = new Float32Array(16_000)
    combined.set(noise, 0)
    combined.set(speech, 8_000)

    worker.postMessage(INIT)
    children[0].child.process.receiveMessage({ type: 'ready' })
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: combined, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // Healthy GPU decodes the noise span [0, 8_000) as empty; only that slice is probed on CPU.
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 8_000,
      speech: true
    })

    expect(children.map((entry) => entry.cpuOnly)).toEqual([false, true])
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 's1', vocabulary: [] },
      { type: 'feed', streamId: 's1', samples: noise, sampleRate: 16_000 },
      { type: 'stop', streamId: 's1' }
    ])

    // Healthy GPU decodes the following speech normally while CPU confirms the noise span is empty.
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: 'real words',
      samples: 16_000,
      speech: true
    })
    children[0].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })
    children[1].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 8_000,
      speech: true
    })
    children[1].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(gpuFailed).toBe(false)
    expect(children[0].child.killed).toBe(false)
    expect(children[1].child.killed).toBe(true)
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'real words' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('skips probing for silence chunks and canceled streams', () => {
    const children: { cpuOnly: boolean; child: ReturnType<typeof createFakeChild> }[] = []
    const worker = spawnSttWorkerWithCpuFallback(
      ({ cpuOnly }) => {
        const child = createFakeChild()
        children.push({ cpuOnly, child })
        return child.process
      },
      { allowGpu: () => true, markGpuFailed: () => undefined }
    )

    const samples = new Float32Array(8_000).fill(0.1)
    worker.postMessage(INIT)
    children[0].child.process.receiveMessage({ type: 'ready' })
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples, sampleRate: 16_000 })
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 8_000
    })
    expect(children).toHaveLength(1)

    worker.postMessage({ type: 'open', streamId: 'canceled', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 'canceled', samples, sampleRate: 16_000 })
    worker.postMessage({ type: 'discard', streamId: 'canceled' })
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 'canceled',
      text: '',
      samples: 8_000,
      speech: true
    })
    expect(children).toHaveLength(1)
  })

  it('flags returned speech only once VAD reaches minimum speech duration', async () => {
    let probs: number[] = []
    const vad = {
      streamFeed: async () => ({ probs, firstFrame: 0, segments: [] }),
      streamFlush: async () => ({ probs: [], firstFrame: 0, segments: [] })
    }
    const segmenter = new VadPauseSegmenter(vad, 16_000, 512)

    // A lone 32 ms click (< 250 ms minimum speech) flushed at stop is not confirmed speech.
    probs = [0.9]
    await segmenter.push(new Float32Array(512))
    expect((await segmenter.flush()).length).toBe(1)
    expect(segmenter.takeReturnedSpeech()).toBe(false)

    // Ten 32 ms speech frames (>= 250 ms) flushed at stop count as confirmed speech.
    probs = Array.from({ length: 10 }, () => 0.9)
    await segmenter.push(new Float32Array(5_120))
    expect((await segmenter.flush()).length).toBe(1)
    expect(segmenter.takeReturnedSpeech()).toBe(true)
    expect(segmenter.takeReturnedSpeech()).toBe(false)
  })
})
