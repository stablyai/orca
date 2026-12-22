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

function createHarness() {
  const children: { cpuOnly: boolean; child: ReturnType<typeof createFakeChild> }[] = []
  const gpu = { failed: false }
  const worker = spawnSttWorkerWithCpuFallback(
    ({ cpuOnly }) => {
      const child = createFakeChild()
      children.push({ cpuOnly, child })
      return child.process
    },
    {
      allowGpu: () => !gpu.failed,
      markGpuFailed: () => {
        gpu.failed = true
      }
    }
  )
  const events: unknown[] = []
  worker.on('message', (event) => events.push(event))
  worker.postMessage(INIT)
  children[0].child.process.receiveMessage({ type: 'ready' })
  const gpuSays = (message: unknown) => children[0].child.process.receiveMessage(message)
  const cpuSays = (message: unknown) => children[1].child.process.receiveMessage(message)
  return { worker, children, gpu, events, gpuSays, cpuSays }
}

const emptySpeech = (samples: number) => ({
  type: 'chunk',
  streamId: 's1',
  text: '',
  samples,
  speech: true
})

describe('STT empty-transcript GPU fallback', () => {
  it('checks each empty speech span on CPU in speech order and promotes CPU once one decodes words', () => {
    const { worker, children, gpu, events, gpuSays, cpuSays } = createHarness()
    const span1 = new Float32Array(16_000).fill(0.25)
    const span2 = new Float32Array(8_000).fill(0.5)
    const span3 = new Float32Array(8_000).fill(0.75)
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: ['Orca'] })
    for (const samples of [span1, span2, span3]) {
      worker.postMessage({ type: 'feed', streamId: 's1', samples, sampleRate: 16_000 })
    }
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // The GPU answers span1 and span3 empty but decodes span2 before CPU has checked span1.
    gpuSays(emptySpeech(16_000))
    gpuSays({ type: 'chunk', streamId: 's1', text: 'middle words', samples: 24_000 })
    gpuSays(emptySpeech(32_000))
    gpuSays({ type: 'stopped', streamId: 's1' })

    expect(children.map((entry) => entry.cpuOnly)).toEqual([false, true])
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 'cpu-span:0:s1', vocabulary: ['Orca'] },
      { type: 'feed', streamId: 'cpu-span:0:s1', samples: span1, sampleRate: 16_000 },
      { type: 'stop', streamId: 'cpu-span:0:s1' },
      { type: 'open', streamId: 'cpu-span:1:s1', vocabulary: ['Orca'] },
      { type: 'feed', streamId: 'cpu-span:1:s1', samples: span3, sampleRate: 16_000 },
      { type: 'stop', streamId: 'cpu-span:1:s1' }
    ])
    expect(events).toEqual([{ type: 'ready' }])

    cpuSays({ type: 'ready' })
    cpuSays({ type: 'chunk', streamId: 'cpu-span:0:s1', text: 'first words', samples: 16_000 })
    expect(gpu.failed).toBe(false)
    cpuSays({ type: 'stopped', streamId: 'cpu-span:0:s1' })

    expect(gpu.failed).toBe(true)
    expect(children[0].child.killed).toBe(true)
    cpuSays({ type: 'chunk', streamId: 'cpu-span:1:s1', text: 'last words', samples: 8_000 })
    cpuSays({ type: 'stopped', streamId: 'cpu-span:1:s1' })

    expect(children[1].child.killed).toBe(false)
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'first words' },
      { type: 'final', streamId: 's1', text: 'middle words' },
      { type: 'final', streamId: 's1', text: 'last words' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('keeps the GPU worker active and unflagged when a noise span precedes real speech', () => {
    const { worker, children, gpu, events, gpuSays, cpuSays } = createHarness()
    const noise = new Float32Array(8_000).fill(0.1)
    const speech = new Float32Array(8_000).fill(0.8)
    const combined = new Float32Array(16_000)
    combined.set(noise, 0)
    combined.set(speech, 8_000)
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: combined, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // Healthy GPU decodes the noise span [0, 8_000) as empty; only that slice is checked on CPU.
    gpuSays(emptySpeech(8_000))
    expect(children[1].child.sent).toEqual([
      INIT,
      { type: 'open', streamId: 'cpu-span:0:s1', vocabulary: [] },
      { type: 'feed', streamId: 'cpu-span:0:s1', samples: noise, sampleRate: 16_000 },
      { type: 'stop', streamId: 'cpu-span:0:s1' }
    ])

    gpuSays({ type: 'chunk', streamId: 's1', text: 'real words', samples: 16_000 })
    gpuSays({ type: 'stopped', streamId: 's1' })
    cpuSays({ type: 'chunk', streamId: 'cpu-span:0:s1', text: '', samples: 8_000 })
    cpuSays({ type: 'stopped', streamId: 'cpu-span:0:s1' })

    expect(gpu.failed).toBe(false)
    expect(children[0].child.killed).toBe(false)
    expect(children[1].child.killed).toBe(true)
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'real words' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('answers a stop the GPU still owes, with the vocabulary, when promoting with no audio left', () => {
    const { worker, children, events, gpuSays, cpuSays } = createHarness()
    const span = new Float32Array(16_000).fill(0.25)
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: ['Orca'] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples: span, sampleRate: 16_000 })
    worker.postMessage({ type: 'stop', streamId: 's1' })

    // The GPU's own stop is still queued behind other work when CPU confirms the span.
    gpuSays(emptySpeech(16_000))
    cpuSays({ type: 'chunk', streamId: 'cpu-span:0:s1', text: 'hello', samples: 16_000 })
    cpuSays({ type: 'stopped', streamId: 'cpu-span:0:s1' })

    expect(children[0].child.killed).toBe(true)
    expect(children[1].child.sent.slice(4)).toEqual([
      { type: 'open', streamId: 's1', vocabulary: ['Orca'] },
      { type: 'stop', streamId: 's1' }
    ])
    cpuSays({ type: 'stopped', streamId: 's1' })
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'hello' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('keeps the GPU and its policy when the CPU check errors after posting text', () => {
    const { worker, children, gpu, events, gpuSays, cpuSays } = createHarness()
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({
      type: 'feed',
      streamId: 's1',
      samples: new Float32Array(16_000),
      sampleRate: 16_000
    })
    worker.postMessage({ type: 'stop', streamId: 's1' })
    gpuSays(emptySpeech(16_000))
    gpuSays({ type: 'stopped', streamId: 's1' })

    cpuSays({ type: 'chunk', streamId: 'cpu-span:0:s1', text: 'maybe', samples: 16_000 })
    cpuSays({ type: 'error', streamId: 'cpu-span:0:s1', error: 'decode failed' })

    expect(gpu.failed).toBe(false)
    expect(children[0].child.killed).toBe(false)
    expect(children[1].child.killed).toBe(true)
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'final', streamId: 's1', text: 'maybe' },
      { type: 'stopped', streamId: 's1' }
    ])
  })

  it('skips checking silence chunks and canceled streams', () => {
    const { worker, children, gpuSays } = createHarness()
    const samples = new Float32Array(8_000).fill(0.1)
    worker.postMessage({ type: 'open', streamId: 's1', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 's1', samples, sampleRate: 16_000 })
    gpuSays({ type: 'chunk', streamId: 's1', text: '', samples: 8_000 })
    expect(children).toHaveLength(1)

    worker.postMessage({ type: 'open', streamId: 'canceled', vocabulary: [] })
    worker.postMessage({ type: 'feed', streamId: 'canceled', samples, sampleRate: 16_000 })
    worker.postMessage({ type: 'discard', streamId: 'canceled' })
    gpuSays({ type: 'chunk', streamId: 'canceled', text: '', samples: 8_000, speech: true })
    expect(children).toHaveLength(1)
  })

  it('flags speech per returned slice from the VAD frames inside it', async () => {
    let probs: number[] = []
    const segmenter = new VadPauseSegmenter(
      fakeVad(() => probs),
      16_000,
      512
    )

    // A lone 32 ms click (< 250 ms minimum speech) flushed at stop is not confirmed speech.
    probs = [0.9]
    await segmenter.push(new Float32Array(512))
    const click = await segmenter.flush()
    expect(click).toHaveLength(1)
    expect(segmenter.isSpeech(click[0])).toBe(false)

    // 1 s of speech, then undecided noise until the 30 s bound splits it: the tail has no speech of its own.
    probs = [...repeat(0.9, 32), ...repeat(0.4, 906)]
    const head = await segmenter.push(new Float32Array(938 * 512))
    const tail = await segmenter.flush()
    expect([head.length, tail.length]).toEqual([1, 1])
    expect(segmenter.isSpeech(head[0])).toBe(true)
    expect(segmenter.isSpeech(tail[0])).toBe(false)
  })

  it('reports where each returned phrase ends in the stream, past the silence it dropped', async () => {
    const probs = [
      ...repeat(0.1, 30),
      ...repeat(0.9, 10),
      ...repeat(0.1, 60),
      ...repeat(0.9, 10),
      ...repeat(0.1, 5)
    ]
    const segmenter = new VadPauseSegmenter(
      fakeVad(() => probs),
      16_000,
      512
    )
    // Sample i holds the value i, so a phrase's samples name their own stream positions.
    const audio = Float32Array.from({ length: probs.length * 512 }, (_, i) => i)

    const phrases = [...(await segmenter.push(audio)), ...(await segmenter.flush())]
    expect(phrases).toHaveLength(2)
    for (const phrase of phrases) {
      const end = segmenter.phraseEnd(phrase) ?? -1
      expect([phrase[0], phrase.at(-1)]).toEqual([end - phrase.length, end - 1])
    }
  })
})

function repeat(probability: number, frames: number): number[] {
  return Array.from({ length: frames }, () => probability)
}

function fakeVad(probs: () => number[]) {
  return {
    streamFeed: async () => ({ probs: probs(), firstFrame: 0, segments: [] }),
    streamFlush: async () => ({ probs: [], firstFrame: 0, segments: [] })
  }
}
