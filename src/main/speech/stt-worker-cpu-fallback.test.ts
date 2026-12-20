import { describe, expect, it } from 'vitest'
import type * as TranscribeCpp from 'transcribe-cpp'
import { LiveDecode } from './stt-live-decode'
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
  it('replays buffered speech on CPU when GPU returns empty text and persists failure once CPU decodes words', () => {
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

    const samples = new Float32Array(16_000).fill(0.25)
    worker.postMessage(INIT)
    children[0].child.process.receiveMessage({ type: 'ready' })
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: ['Orca'] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // Vulkan finishes without throwing, posting an empty speech chunk followed by stream stop.
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 16_000,
      speech: true
    })
    children[0].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(children[0].child.killed).toBe(true)
    expect(children.map((entry) => entry.cpuOnly)).toEqual([false, true])
    expect(gpuFailed).toBe(false)
    expect(events).toEqual([{ type: 'ready' }])
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 's1', vocabulary: ['Orca'] },
      { type: 'feed', streamId: 's1', samples, sampleRate: 16_000 },
      { type: 'stop', streamId: 's1' }
    ])

    children[1].child.process.receiveMessage({ type: 'ready' })
    expect(gpuFailed).toBe(false)

    children[1].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: 'hello world',
      samples: 16_000,
      speech: true
    })
    children[1].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(gpuFailed).toBe(true)
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'hello world' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('trims silence without falling back and leaves GPU enabled when CPU also decodes noise as empty', () => {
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

    const silence = new Float32Array(8_000)
    const noise = new Float32Array(8_000).fill(0.1)
    worker.postMessage(INIT)
    children[0].child.process.receiveMessage({ type: 'ready' })
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: silence, sampleRate: 16_000 })
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 8_000
    })

    expect(children).toHaveLength(1)

    // A canceled stream's empty GPU chunk must not restart the worker onto CPU.
    worker.postMessage({ type: 'open', streamId: 'canceled', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 'canceled', samples: noise, sampleRate: 16_000 })
    worker.postMessage({ type: 'discard', streamId: 'canceled' })
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 'canceled',
      text: '',
      samples: 8_000,
      speech: true
    })
    expect(children).toHaveLength(1)

    worker.postMessage({ type: 'feed', streamId: 's1', samples: noise, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })
    children[0].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 16_000,
      speech: true
    })

    expect(children.map((entry) => entry.cpuOnly)).toEqual([false, true])
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 's1', vocabulary: [] },
      { type: 'feed', streamId: 's1', samples: noise, sampleRate: 16_000 },
      { type: 'stop', streamId: 's1' },
      { type: 'discard', streamId: 'canceled' }
    ])

    children[1].child.process.receiveMessage({ type: 'ready' })
    children[1].child.process.receiveMessage({
      type: 'chunk',
      streamId: 's1',
      text: '',
      samples: 8_000,
      speech: true
    })
    children[1].child.process.receiveMessage({ type: 'stopped', streamId: 's1' })

    expect(gpuFailed).toBe(false)
  })

  it('flags returned speech only once VAD reaches minimum speech duration across offline and live streams', async () => {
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

    let committedMs = 0
    const fakeSession = {
      stream: async () => ({
        text: { full: '', committed: '', uncommitted: '' },
        feed: async (chunk: Float32Array) => {
          committedMs += (chunk.length / 16_000) * 1000
          return { resultChanged: false, audioCommittedMs: committedMs }
        },
        finalize: async () => ({ resultChanged: false, audioCommittedMs: committedMs }),
        reset: () => undefined
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LiveDecode only calls session.stream() and stream.feed/finalize/reset/text.
    const live = new LiveDecode(fakeSession as unknown as TranscribeCpp.Session, {}, 16_000, {
      vad,
      frameSamples: 512
    })

    // Undecoded speech is held past the 2 s quiet window instead of advancing silence coverage.
    probs = Array.from({ length: 80 }, () => 0.9)
    expect(await live.feed(new Float32Array(40_960), 40_960)).toBeNull()
    expect(await live.end(true)).toEqual({ text: '', speech: true })
  })
})
