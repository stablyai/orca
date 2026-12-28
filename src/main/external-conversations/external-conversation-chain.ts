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

/** Serialize each conversation; cancellation aborts its head and settles queued work without undoing prior writes. */
export class ConversationChain {
  private readonly lanes = new Map<string, Lane>()
  private readonly recentActivity = new Map<string, number>()
  private activitySeq = 0

  constructor(private readonly signal: AbortSignal) {}

  /** Read-only: whether this conversation currently has queued, preparing, or running lane work. */
  hasPending(id: string): boolean {
    return this.lanes.has(id)
  }

  /** Read-only monotonic token bumped on each enqueue or cancel for this conversation. */
  activityToken(id: string): number {
    return this.recentActivity.get(id) ?? 0
  }

  private noteActivity(id: string): void {
    this.recentActivity.delete(id)
    this.recentActivity.set(id, ++this.activitySeq)
    if (this.recentActivity.size > 512) {
      const oldest = this.recentActivity.keys().next().value
      if (oldest !== undefined) {
        this.recentActivity.delete(oldest)
      }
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
      const asker = await unlessStopped(signal, prepare())
      return 'outcome' in asker ? asker : run({ ...message, asker }, signal)
    })
  }

  /** Waits in the lane after its queued items for `work`, which it starts; a cancel ends the wait
   *  at once (the work goes on alone, told by `signal`) and it comes back refused. */
  after(id: string, work?: QueuedWork): Promise<Delivery> {
    return this.enqueue(id, async (signal) => {
      const done = (work?.(signal) ?? Promise.resolve()).then(
        () => null,
        () => null
      )
      return (await unlessStopped(signal, done)) ?? { outcome: 'accepted' }
    })
  }

  /** Resolves true if no running work could publish; laneSignal protects a replacement lane. */
  cancel(id: string, reason: ConnectorRefusal, laneSignal?: AbortSignal): Promise<boolean> | null {
    const lane = this.lanes.get(id)
    if (!lane || (laneSignal && lane.signal !== laneSignal)) {
      return null
    }
    this.noteActivity(id)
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
