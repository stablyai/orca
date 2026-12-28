import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'
import type { BoundTerminal } from '../attachment/bound-terminal'
import type { StreamLink } from '../attachment/stream-link'
import type {
  RemoteRuntimeInputJournal,
  RemoteRuntimeInputSegment
} from './remote-runtime-input-journal'

const MAX_WAITING_QUERY_REPLIES = 64

/** Input typed while a size claim still waits for a stream. It goes out right after the claim, in order and once. */
export class ClaimGatedInput {
  private waiting = false
  private segments: RemoteRuntimeInputSegment[] = []
  private queryReplies = 0
  private readonly settledWaiters = new Set<(claimed: boolean) => void>()

  constructor(
    private readonly bound: Pick<BoundTerminal, 'endpoint'>,
    private readonly streamLink: Pick<StreamLink, 'handle'>,
    private readonly inputJournal: Pick<RemoteRuntimeInputJournal, 'send'>
  ) {}

  /** A claim has no stream yet, so input must queue behind it. */
  get isWaiting(): boolean {
    return this.waiting
  }

  startWaiting(): void {
    this.waiting = true
  }

  queue(text: string, queryReply: boolean, flagQueryReply: boolean): void {
    if (queryReply && this.queryReplies >= MAX_WAITING_QUERY_REPLIES) {
      this.dropOldestReply()
    }
    const tail = this.segments.at(-1)
    if (!queryReply && tail && !tail.queryReply) {
      tail.text += text
      return
    }
    this.segments.push({
      text,
      queryReply,
      ...(flagQueryReply !== queryReply ? { flagQueryReply } : {})
    })
    if (queryReply) {
      this.queryReplies += 1
    }
  }

  /** The wait is over: sends what is queued. Why always both: ending the wait alone would strand these keys (#16325). */
  drainTo(stream: RemoteRuntimeMultiplexedTerminal): void {
    const queued = this.segments
    this.waiting = false
    this.empty()
    const streamHandle = this.streamLink.handle
    if (stream.acknowledgesInput() && streamHandle) {
      this.inputJournal.send(stream, this.bound.endpoint(streamHandle), queued)
    } else {
      for (const segment of queued) {
        stream.sendInput(segment.text, undefined, segment.flagQueryReply ?? segment.queryReply)
      }
    }
    this.settle(true)
  }

  /** The stream is lost: typing is handed over, replies meant for that stream are dropped. The wait itself goes on. */
  moveTypingTo(hold: (text: string) => void): void {
    for (const segment of this.segments) {
      if (!segment.queryReply) {
        hold(segment.text)
      }
    }
    this.empty()
  }

  /** The claim will not go out: drops what is still queued. */
  abandon(): void {
    this.waiting = false
    this.empty()
    this.settle(false)
  }

  /** True once the claim is on a stream, false when it was abandoned. */
  whenSettled(): Promise<boolean> {
    return new Promise((resolve) => {
      this.settledWaiters.add(resolve)
    })
  }

  private dropOldestReply(): void {
    const oldest = this.segments.findIndex((segment) => segment.queryReply)
    if (oldest === -1) {
      return
    }
    this.segments.splice(oldest, 1)
    this.queryReplies -= 1
    const left = this.segments[oldest - 1]
    const right = this.segments[oldest]
    if (left && right && !left.queryReply && !right.queryReply) {
      left.text += right.text
      this.segments.splice(oldest, 1)
    }
  }

  private empty(): void {
    this.segments = []
    this.queryReplies = 0
  }

  private settle(claimed: boolean): void {
    for (const resolve of this.settledWaiters) {
      resolve(claimed)
    }
    this.settledWaiters.clear()
  }
}
