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

/** Removes decoded audio up to `decodedSamples`, optionally returning a copy of exactly the removed slice. */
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
    // Copies, not views: transports that send the backing buffer then carry only this span.
    if (collect) {
      slice.push({ ...first, samples: first.samples.slice(0, taken) })
    }
    if (end > decodedSamples) {
      stream.feeds[0] = { ...first, samples: first.samples.subarray(taken) }
      stream.start = decodedSamples
      return slice
    }
    stream.feeds.shift()
    stream.start = end
  }
  return slice
}

const SPAN_CHECK_PREFIX = 'cpu-span:'

/** Span checks run as their own streams on the CPU child; session stream ids never take this form. */
export function isSpanCheckId(streamId: string | undefined): boolean {
  return streamId?.startsWith(SPAN_CHECK_PREFIX) === true
}

export type SpanCheck = {
  readonly streamId: string
  readonly texts: string[]
  /** The CPU finished this span without an error. */
  ok: boolean
  settled: boolean
}

type CheckerMessage = { type: string; streamId?: string; text?: string }

/**
 * Re-decodes empty GPU speech spans on one CPU child, in the order they arrive, so noise never disables a
 * healthy GPU. Each span is its own stream there, so text belongs to exactly the span that was sent.
 */
export class CpuSpanChecker {
  readonly child: SttWorkerProcess
  private readonly checks = new Map<string, SpanCheck>()
  private nextId = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private adopted = false
  private closed = false

  constructor(
    private readonly params: {
      spawn: (options: { cpuOnly: boolean }) => SttWorkerProcess
      init: Extract<SttWorkerRequest, { type: 'init' }> | null
      timeoutMs: number
      onSettled: (check: SpanCheck) => void
      /** The child errored, exited or stalled; every span still pending settled without a result. */
      onFailed: () => void
    }
  ) {
    this.child = params.spawn({ cpuOnly: true })
    this.child.on('message', this.receive)
    this.child.on('exit', this.fail)
    if (params.init) {
      this.child.postMessage(params.init)
    }
  }

  get idle(): boolean {
    return this.checks.size === 0
  }

  check(streamId: string, open: Open | null, feeds: Feed[]): SpanCheck {
    const id = `${SPAN_CHECK_PREFIX}${this.nextId++}:${streamId}`
    const check: SpanCheck = { streamId, texts: [], ok: false, settled: false }
    this.checks.set(id, check)
    this.child.postMessage({ type: 'open', streamId: id, vocabulary: open?.vocabulary ?? [] })
    for (const feed of feeds) {
      this.child.postMessage({ ...feed, streamId: id })
    }
    this.child.postMessage({ type: 'stop', streamId: id })
    if (!this.timer && !this.adopted) {
      this.timer = setTimeout(this.fail, this.params.timeoutMs)
      this.timer.unref?.()
    }
    return check
  }

  /** A canceled dictation wants no text: its spans stop decoding and never release. */
  cancel(streamId: string): void {
    for (const [id, check] of this.checks) {
      if (check.streamId === streamId) {
        this.checks.delete(id)
        this.child.postMessage({ type: 'discard', streamId: id })
      }
    }
    if (this.idle) {
      this.clearTimer()
    }
  }

  /** Hands the child over as the dictation worker; spans already sent still settle here. */
  adopt(): SttWorkerProcess {
    this.adopted = true
    // Spans already queued keep their watchdog: a hung one must not hold the dictations queued behind it.
    if (this.idle) {
      this.clearTimer()
    }
    return this.child
  }

  /** Stops listening without settling anything, for teardown. */
  close(): void {
    this.closed = true
    this.clearTimer()
    this.checks.clear()
    this.child.off('message', this.receive)
    this.child.off('exit', this.fail)
  }

  /** Settles every pending span without a result, as when the child errored, exited or stalled. */
  readonly fail = (): void => {
    if (this.closed) {
      return
    }
    const pending = [...this.checks.values()]
    // A taken-over child keeps serving dictations: drop the abandoned spans from its queue.
    for (const id of this.checks.keys()) {
      this.child.postMessage({ type: 'discard', streamId: id })
    }
    this.close()
    for (const check of pending) {
      check.settled = true
      this.params.onSettled(check)
    }
    this.params.onFailed()
  }

  private readonly receive = (message: CheckerMessage): void => {
    if (this.closed) {
      return
    }
    // Model loading reports each step, so a slow cold load isn't taken for a hung CPU.
    this.timer?.refresh()
    const id = message.streamId
    const check = id === undefined ? undefined : this.checks.get(id)
    if (message.type === 'error' && (check || id === undefined)) {
      this.fail()
      return
    }
    if (!check || id === undefined) {
      return
    }
    if (message.type === 'chunk' && message.text) {
      check.texts.push(message.text)
    } else if (message.type === 'stopped') {
      this.checks.delete(id)
      if (this.idle) {
        this.clearTimer()
      }
      check.ok = true
      check.settled = true
      this.params.onSettled(check)
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
