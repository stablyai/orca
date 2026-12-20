import type { SttWorkerProcess, SttWorkerRequest } from './stt-worker-process'

export type Feed = Extract<SttWorkerRequest, { type: 'feed' }>
export type Open = Extract<SttWorkerRequest, { type: 'open' }>
/** A dictation's audio the GPU has not decoded yet, kept for a CPU replay. */
export type StreamBacklog = {
  open: Open | null
  feeds: Feed[]
  /** Input samples before feeds[0], in the stream's own count. */
  start: number
  seconds: number
  pending: 'stop' | 'discard' | null
}

/** Replays a buffered stream to `target`, skipping audio for canceled dictations. */
export function replayStreamBacklog(
  target: SttWorkerProcess,
  streamId: string,
  stream: StreamBacklog
): void {
  if (stream.pending !== 'discard') {
    if (stream.open) {
      target.postMessage(stream.open)
    }
    for (const feed of stream.feeds) {
      target.postMessage(feed)
    }
  }
  if (stream.pending) {
    target.postMessage({ type: stream.pending, streamId })
  }
}

/** Removes decoded audio up to `decodedSamples`, optionally returning the exact removed slice. */
export function consumeStreamBacklog(
  stream: StreamBacklog,
  decodedSamples: number,
  collect: boolean
): Feed[] {
  const slice: Feed[] = []
  while (stream.feeds.length > 0 && stream.start < decodedSamples) {
    const first = stream.feeds[0]
    const end = stream.start + first.samples.length
    const taken = Math.min(first.samples.length, decodedSamples - stream.start)
    stream.seconds -= taken / first.sampleRate
    if (end > decodedSamples) {
      if (collect) {
        // Slice (not subarray) so transports that read the backing buffer send only this span.
        slice.push({ ...first, samples: first.samples.slice(0, taken) })
      }
      stream.feeds[0] = { ...first, samples: first.samples.subarray(taken) }
      stream.start = decodedSamples
      return slice
    }
    if (collect) {
      slice.push(first)
    }
    stream.feeds.shift()
    stream.start = end
  }
  return slice
}

type ProbeMessage = {
  type: 'chunk' | 'ready' | 'loading' | 'stopped' | 'discarded' | 'error' | 'partial' | 'final'
  streamId?: string
  text?: string
}

export type CpuSpanProbeHandle = {
  readonly streamId: string
  heldStopped: boolean
  cancel(): void
}

/** Re-decodes a single empty GPU speech span on CPU so noise never disables a healthy GPU. */
export function startCpuSpanProbe(params: {
  spawn: (options: { cpuOnly: boolean }) => SttWorkerProcess
  init: Extract<SttWorkerRequest, { type: 'init' }> | null
  streamId: string
  open: Open | null
  spanFeeds: Feed[]
  timeoutMs: number
  onConfirmedText: (text: string) => void
  onSettled: (probe: {
    child: SttWorkerProcess
    streamId: string
    confirmedText: boolean
    heldStopped: boolean
    canceled: boolean
    failed: boolean
  }) => void
}): CpuSpanProbeHandle {
  const child = params.spawn({ cpuOnly: true })
  let confirmedText = false
  let canceled = false
  let settled = false

  const handle: CpuSpanProbeHandle = {
    streamId: params.streamId,
    heldStopped: false,
    cancel() {
      if (settled) {
        return
      }
      canceled = true
      finish(false)
    }
  }

  const finish = (failed: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    child.off('message', onMessage)
    child.off('exit', onExit)
    params.onSettled({
      child,
      streamId: params.streamId,
      confirmedText,
      heldStopped: handle.heldStopped,
      canceled,
      failed
    })
  }

  const onMessage = (message: ProbeMessage): void => {
    if (settled || canceled) {
      return
    }
    if (message.type === 'loading') {
      timer.refresh()
      return
    }
    if (message.type === 'error') {
      finish(true)
      return
    }
    if (message.type === 'chunk' && message.streamId === params.streamId && message.text) {
      confirmedText = true
      params.onConfirmedText(message.text)
      return
    }
    if (message.type === 'stopped' && message.streamId === params.streamId) {
      finish(false)
    }
  }
  const onExit = (): void => finish(true)

  child.on('message', onMessage)
  child.on('exit', onExit)
  const timer = setTimeout(() => finish(true), params.timeoutMs)
  timer.unref?.()

  if (params.init) {
    child.postMessage(params.init)
  }
  child.postMessage(params.open ?? { type: 'open', streamId: params.streamId, vocabulary: [] })
  for (const feed of params.spanFeeds) {
    child.postMessage(feed)
  }
  child.postMessage({ type: 'stop', streamId: params.streamId })

  return handle
}
