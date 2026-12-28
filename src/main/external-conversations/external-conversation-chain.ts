import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_REFUSALS,
  refused,
  type ConnectorRefusal,
  type Delivery,
  type Refused
} from './external-conversation-types'

type Lane = {
  controller: AbortController
  signal: AbortSignal
  tail: Promise<unknown>
  // Aborted followers settle before the running item, so the tail cannot prove it ended.
  running: Promise<Delivery> | null
}

export function refusalOf(signal: AbortSignal): ConnectorRefusal {
  return CONNECTOR_REFUSALS.find((reason) => reason === signal.reason) ?? 'connectors_disabled'
}

/** Readies who asks once a delivery's place in the queue comes; a refusal ends the delivery there. */
export type ReadyAsker = () => Promise<ConnectorAsker | Refused>

/** What `work` comes to, or a refusal as soon as `signal` ends the wait; the work goes on alone. */
async function unlessStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T | Refused> {
  let onAbort = (): void => {}
  const stopped = new Promise<Refused>((resolve) => {
    onAbort = () => resolve(refused(refusalOf(signal)))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
  })
  try {
    const done = await Promise.race([work, stopped])
    return signal.aborted ? await stopped : done
  } finally {
    // Its lane may outlive it: a listener left on its signal would be kept as long as the lane.
    signal.removeEventListener('abort', onAbort)
  }
}

/** Work run in a conversation's queue, told by `signal` when a Stop ends its wait. */
export type QueuedWork = (signal: AbortSignal) => Promise<unknown>

export type ConversationChainPin = {
  /** Monotonic count of enqueues, cancels, and tracked activity on this conversation since pinning. */
  revision: () => number
  /** Releases this pin so idle conversations retain no memory. */
  release: () => void
}

/** Serialize each conversation; cancellation aborts its head and settles queued work without undoing prior writes. */
export class ConversationChain {
  private readonly lanes = new Map<string, Lane>()
  private readonly unsettled = new Map<string, number>()
  private readonly pinned = new Map<string, { refs: number; revision: number }>()

  constructor(private readonly signal: AbortSignal) {}

  /** Read-only: whether this conversation currently has queued, preparing, running, or unsettled work. */
  hasPending(id: string): boolean {
    return this.lanes.has(id) || (this.unsettled.get(id) ?? 0) > 0
  }

  /** Pins an exact activity counter for the duration of a close check without bounded eviction. */
  pinActivity(id: string): ConversationChainPin {
    const entry = this.pinned.get(id) ?? { refs: 0, revision: 0 }
    entry.refs += 1
    this.pinned.set(id, entry)
    let released = false
    return {
      revision: () => entry.revision,
      release: () => {
        if (released) {
          return
        }
        released = true
        entry.refs -= 1
        if (entry.refs <= 0 && this.pinned.get(id) === entry) {
          this.pinned.delete(id)
        }
      }
    }
  }

  /** Tracks out-of-lane work (e.g., an aborted callback or Stop request) through settlement. */
  trackActivity<T>(id: string, work: Promise<T>): Promise<T> {
    this.noteActivity(id)
    this.unsettled.set(id, (this.unsettled.get(id) ?? 0) + 1)
    const done = () => {
      const next = (this.unsettled.get(id) ?? 1) - 1
      if (next > 0) {
        this.unsettled.set(id, next)
      } else {
        this.unsettled.delete(id)
      }
      this.noteActivity(id)
    }
    void work.then(done, done)
    return work
  }

  private noteActivity(id: string): void {
    const pin = this.pinned.get(id)
    if (pin) {
      pin.revision += 1
    }
  }

  enqueue(id: string, run: (signal: AbortSignal) => Promise<Delivery>): Promise<Delivery> {
    this.noteActivity(id)
    const lane = this.lanes.get(id) ?? this.openLane(id)
    if (lane.signal.aborted) {
      return Promise.resolve(refused(refusalOf(lane.signal)))
    }
    const previous = lane.tail
    const turn = new Promise<void>((resolve) => {
      const onAbort = (): void => resolve()
      lane.signal.addEventListener('abort', onAbort, { once: true })
      void previous.then(() => {
        lane.signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    const result = turn.then(() => {
      if (lane.signal.aborted) {
        return refused(refusalOf(lane.signal))
      }
      const running = run(lane.signal)
      lane.running = running
      return running.finally(() => {
        lane.running = null
        if (lane.signal.aborted && this.lanes.get(id) === lane) {
          this.lanes.delete(id)
        }
      })
    })
    const tail = result.catch(() => undefined)
    lane.tail = tail
    void tail.then(() => {
      if (this.lanes.get(id) === lane && lane.tail === tail && !lane.running) {
        this.lanes.delete(id)
      }
    })
    return result
  }

  /** Hands `message` to `run` in the lane, with the asker `prepare` readies just before. */
  deliver<Message extends { asker?: ConnectorAsker }>(
    id: string,
    message: Message,
    prepare: ReadyAsker | undefined,
    run: (message: Message, signal: AbortSignal) => Promise<Delivery>
  ): Promise<Delivery> {
    return this.enqueue(id, async (signal) => {
      if (!prepare) {
        return run(message, signal)
      }
      const asker = await unlessStopped(signal, this.trackActivity(id, prepare()))
      return 'outcome' in asker ? asker : run({ ...message, asker }, signal)
    })
  }

  /** Waits in the lane after its queued items for `work`, which it starts; a cancel ends the wait
   *  at once (the work goes on alone, told by `signal`) and it comes back refused. */
  after(id: string, work?: QueuedWork): Promise<Delivery> {
    return this.enqueue(id, async (signal) => {
      const done = this.trackActivity(
        id,
        (work?.(signal) ?? Promise.resolve()).then(
          () => null,
          () => null
        )
      )
      return (await unlessStopped(signal, done)) ?? { outcome: 'accepted' }
    })
  }

  /** Resolves true if no running work could publish; laneSignal protects a replacement lane. */
  cancel(id: string, reason: ConnectorRefusal, laneSignal?: AbortSignal): Promise<boolean> | null {
    this.noteActivity(id)
    const lane = this.lanes.get(id)
    if (!lane || (laneSignal && lane.signal !== laneSignal)) {
      return null
    }
    lane.controller.abort(reason)
    if (!lane.running) {
      this.lanes.delete(id)
      return Promise.resolve(true)
    }
    return lane.running.then(
      (delivery) => delivery.outcome === 'refused',
      () => false
    )
  }

  private openLane(id: string): Lane {
    const controller = new AbortController()
    const lane: Lane = {
      controller,
      signal: AbortSignal.any([this.signal, controller.signal]),
      tail: Promise.resolve(),
      running: null
    }
    this.lanes.set(id, lane)
    return lane
  }
}
