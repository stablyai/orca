import {
  deliverToSubscriber,
  type SubscriberDeliveryPort
} from './agent-session-subscriber-catch-up'
import { republishSubscriberBackgroundTasks } from './agent-session-live-publications'
import { publishSubscriberLiveText } from './agent-session-subscriber-live-text'
import {
  SubscriberFrameOwed,
  SubscriberFrameSuperseded
} from './agent-session-subscriber-frame-capture'
import {
  SubscriberDeliveryLane,
  type SubscriberCatchUp,
  type SubscriberContextUsage,
  type SubscriberDeliveryLaneRunners,
  type SubscriberDeliveryRetention
} from './agent-session-subscriber-delivery-lane'
import type { Subscriber } from './agent-session-subscribe-input'

type LaneOwner = {
  deliveryPort: () => SubscriberDeliveryPort
  emitContextUsage: (subscriber: Subscriber, next: SubscriberContextUsage) => Promise<unknown>
  now: () => number
  isActive: (subscriber: Subscriber) => boolean
  fail: (subscriber: Subscriber, error: unknown) => void
}

/** How one subscriber's lane runs each kind of waiting work. */
export function subscriberLaneRunners(
  subscriber: Subscriber,
  owner: LaneOwner
): SubscriberDeliveryLaneRunners {
  const { sessionId } = subscriber
  return {
    catchUp: ({ journal, port, hostNow, activity }) =>
      deliverToSubscriber(port, { subscriber, journal, hostNow, emitCheckpoint: false, activity }),
    backgroundTasks: () =>
      republishSubscriberBackgroundTasks(owner.deliveryPort(), subscriber, sessionId, owner.now()),
    contextUsage: (next) => owner.emitContextUsage(subscriber, next),
    liveText: ({ journal, fence, items, hostNow }) =>
      publishSubscriberLiveText(owner.deliveryPort(), {
        sessionId,
        journal,
        fence,
        items,
        subscribers: [subscriber],
        hostNow
      }),
    mergeCatchUp: mergeSubscriberCatchUp,
    runnable: () => owner.isActive(subscriber),
    failed: (error, catchUpWaiting) => {
      if (error instanceof SubscriberFrameSuperseded) {
        return
      }
      // A waiting catch-up sends it. Otherwise end the stream, so its reader resumes from its cursor;
      // a reader that cannot resume stays for the next publication.
      if (error instanceof SubscriberFrameOwed && (catchUpWaiting || !subscriber.end)) {
        return
      }
      owner.fail(subscriber, error)
    },
    now: owner.now
  }
}

/** The newer fan-out's reads are fresher; a text-only commit never hides an owed queue read. */
export function mergeSubscriberCatchUp(
  pending: SubscriberCatchUp,
  next: SubscriberCatchUp
): SubscriberCatchUp | undefined {
  if (pending.journal !== next.journal) {
    return undefined
  }
  const queueChanged = pending.queueChanged || next.queueChanged
  const activity = next.activity !== undefined ? next.activity : pending.activity
  return {
    journal: next.journal,
    port: queueChanged === next.queueChanged ? next.port : next.queuePort(),
    queuePort: next.queuePort,
    queueChanged,
    hostNow: next.hostNow,
    ...(activity !== undefined ? { activity } : {})
  }
}

/** Each subscriber's delivery lane, made on first use and cleared when the subscriber drops. */
export class SubscriberLanes {
  private readonly lanes = new WeakMap<Subscriber, SubscriberDeliveryLane>()

  constructor(private readonly owner: LaneOwner) {}

  of(subscriber: Subscriber): SubscriberDeliveryLane {
    let lane = this.lanes.get(subscriber)
    if (!lane) {
      lane = new SubscriberDeliveryLane(subscriberLaneRunners(subscriber, this.owner))
      this.lanes.set(subscriber, lane)
    }
    return lane
  }

  clear(subscriber: Subscriber): void {
    this.lanes.get(subscriber)?.clear()
  }

  /** Busy lanes of every live subscriber. */
  retention(
    bySession: ReadonlyMap<string, ReadonlyMap<string, Subscriber>>,
    now: number,
    counted: Set<object>
  ): SubscriberDeliveryRetention[] {
    const retained: SubscriberDeliveryRetention[] = []
    for (const session of bySession.values()) {
      for (const subscriber of session.values()) {
        const lane = this.lanes.get(subscriber)
        if (lane && !lane.idle) {
          retained.push(lane.retention(now, counted))
        }
      }
    }
    return retained
  }
}
