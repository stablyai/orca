import {
  browserScreencastFrameBudgetsEqual,
  mergeBrowserScreencastFrameBudgets
} from '../../../browser/cdp/screencast/browser-screencast-frame-budget'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastLaneViewers,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import { CLEARED_SCREENCAST_VIEWPORT, hasScreencastViewportSize } from './browser-screencast-budget'
import type {
  ActiveBrowserScreencastLane,
  ActiveBrowserScreencastPage,
  ActiveBrowserScreencastSubscriber
} from './browser-screencast-contracts'
import { screencastSubscriberIsGhost } from './browser-screencast-ghost-subscriber-eviction'
import {
  cancelScreencastSubscriberFrameRetry,
  deliverScreencastSubscriberFrame
} from './browser-screencast-subscriber-frame-delivery'

// Each lane is one more encode of every page frame on the host; viewers past the cap share the nearest.
const MAX_SCREENCAST_LANES_PER_PAGE = 3

export function createScreencastLane(
  opened: Promise<BrowserScreencastLane>,
  subscriptionIds: Set<string>,
  appliedBudget: BrowserScreencastFrameBudget
): ActiveBrowserScreencastLane {
  // Joiners await it; a lane nobody joined yet must not report an unhandled rejection.
  opened.catch(() => {})
  return { opened, subscriptionIds, appliedBudget, lastFrame: null }
}

type ScreencastPageMembers = Pick<
  ActiveBrowserScreencastPage,
  | 'subscribers'
  | 'viewportOwnerSubscriptionId'
  | 'appliedViewport'
  | 'viewportMutationSeq'
  | 'stopping'
  | 'lanes'
>

/** Records the initial stream start viewport as applied if no later mutation superseded it. */
export function recordInitialScreencastPageViewport(
  page: Pick<
    ActiveBrowserScreencastPage,
    'viewportOwnerSubscriptionId' | 'appliedViewport' | 'viewportMutationSeq'
  >,
  subscriptionId: string,
  viewport: BrowserScreencastViewport
): void {
  if (
    (page.viewportMutationSeq ?? 0) === 0 &&
    page.viewportOwnerSubscriptionId === subscriptionId
  ) {
    page.appliedViewport = viewport
  }
}

/** Applies a viewport update to `session` and tracks page-wide applied state across ownership handoffs and coalesced calls. */
export function startScreencastPageViewportUpdate(
  page: Pick<
    ActiveBrowserScreencastPage,
    'viewportOwnerSubscriptionId' | 'appliedViewport' | 'viewportMutationSeq'
  >,
  session: Pick<BrowserScreencastSession, 'updateViewport'>,
  viewport: BrowserScreencastViewport,
  ownerSubscriptionId: string | null
): { seq: number; done: Promise<boolean> } {
  const seq = (page.viewportMutationSeq ?? 0) + 1
  page.viewportMutationSeq = seq
  page.viewportOwnerSubscriptionId = ownerSubscriptionId
  page.appliedViewport = null
  const done = session.updateViewport(viewport).then(() => {
    if (page.viewportMutationSeq !== seq) {
      return false
    }
    page.appliedViewport = viewport
    return true
  })
  return { seq, done }
}

/** Fans a lane's frames out to its viewers, and tells the lane when one of their links falls behind. */
export function screencastLaneViewers(
  record: ScreencastPageMembers & Pick<ActiveBrowserScreencastPage, 'session'>,
  viewers: ReadonlySet<string>
): BrowserScreencastLaneViewers {
  const onFrame: BrowserScreencastLaneViewers['onFrame'] = (bytes) => {
    const lane = record.lanes.find((candidate) => candidate.subscriptionIds === viewers)
    if (lane) {
      lane.lastFrame = bytes
    }
    const ghosts: string[] = []
    for (const subscriptionId of viewers) {
      const subscriber = record.subscribers.get(subscriptionId)
      if (!subscriber) {
        continue
      }
      deliverScreencastSubscriberFrame(subscriber, bytes)
      if (screencastSubscriberIsGhost(subscriber.delivery)) {
        ghosts.push(subscriptionId)
      }
    }
    // Finish fan-out before eviction can tear down the shared session.
    for (const subscriptionId of ghosts) {
      if (record.session) {
        leaveScreencastPage(record, subscriptionId, record.session)
      }
    }
    return true
  }
  return {
    onFrame,
    // A held frame can also be waiting for the initial credit window to grow on a high-RTT link.
    isViewerBacklogged: () =>
      Array.from(viewers).some((id) => {
        const subscriber = record.subscribers.get(id)
        return (
          subscriber?.pendingFrame != null &&
          (subscriber.pendingFrameRetry !== null ||
            subscriber.frameCredit?.credit.isCongested?.() !== false)
        )
      })
  }
}

/** The lane a joining viewer shares: one at its budget, else a new one, else the nearest at the cap. */
export function joinScreencastLane(
  page: Pick<ActiveBrowserScreencastPage, 'lanes' | 'started'>,
  budget: BrowserScreencastFrameBudget,
  laneViewers: (viewers: ReadonlySet<string>) => BrowserScreencastLaneViewers
): ActiveBrowserScreencastLane {
  const same = page.lanes.find((lane) =>
    browserScreencastFrameBudgetsEqual(lane.appliedBudget, budget)
  )
  if (same) {
    return same
  }
  if (page.lanes.length < MAX_SCREENCAST_LANES_PER_PAGE) {
    const viewers = new Set<string>()
    const lane = createScreencastLane(
      page.started.then((session) => session.openLane(budget, laneViewers(viewers))),
      viewers,
      budget
    )
    page.lanes.push(lane)
    return lane
  }
  // Pace matters most: a desktop on a phone's lane would drop to the phone's frame rate.
  const distance = (lane: ActiveBrowserScreencastLane): [number, number] => [
    Math.abs(lane.appliedBudget.minFrameIntervalMs - budget.minFrameIntervalMs),
    Math.abs(
      lane.appliedBudget.maxWidth * lane.appliedBudget.maxHeight -
        budget.maxWidth * budget.maxHeight
    )
  ]
  return page.lanes.reduce((best, lane) => {
    const [pace, area] = distance(lane)
    const [bestPace, bestArea] = distance(best)
    return pace < bestPace || (pace === bestPace && area < bestArea) ? lane : best
  })
}

export function leaveScreencastPage(
  page: ScreencastPageMembers,
  subscriptionId: string,
  session: BrowserScreencastSession
): void {
  const subscriber = page.subscribers.get(subscriptionId)
  if (!subscriber) {
    return
  }
  page.subscribers.delete(subscriptionId)
  const { lane } = subscriber
  lane.subscriptionIds.delete(subscriptionId)
  cancelScreencastSubscriberFrameRetry(subscriber)
  subscriber.resolveDone()
  if (page.subscribers.size === 0) {
    page.viewportOwnerSubscriptionId = null
    page.appliedViewport = null
    page.stopping = true
    session.stop()
    return
  }
  if (page.viewportOwnerSubscriptionId === subscriptionId) {
    const fallback = Array.from(page.subscribers.entries()).findLast(([, candidate]) =>
      hasScreencastViewportSize(candidate.viewport)
    )
    // Clear emulation when the last sized owner leaves while sizeless viewers keep the stream open.
    void startScreencastPageViewportUpdate(
      page,
      session,
      fallback?.[1].viewport ?? CLEARED_SCREENCAST_VIEWPORT,
      fallback?.[0] ?? null
    ).done.catch(() => {})
  }
  leaveScreencastLane(page, lane)
}

/** A viewer left a page others still watch: close its lane if empty, else re-merge the lane's budget. */
function leaveScreencastLane(
  page: Pick<ActiveBrowserScreencastPage, 'subscribers' | 'lanes'>,
  lane: ActiveBrowserScreencastLane
): void {
  if (lane.subscriptionIds.size > 0) {
    // Departed viewers must not pin their lane's frame budget.
    void applyScreencastLaneFrameBudget(page, lane).catch(() => {})
    return
  }
  const index = page.lanes.indexOf(lane)
  if (index !== -1) {
    page.lanes.splice(index, 1)
  }
  lane.lastFrame = null
  void lane.opened.then((opened) => opened.stop()).catch(() => {})
}

export async function applyScreencastLaneFrameBudget(
  page: Pick<ActiveBrowserScreencastPage, 'subscribers'>,
  lane: ActiveBrowserScreencastLane
): Promise<void> {
  const merged = mergeBrowserScreencastFrameBudgets(
    Array.from(lane.subscriptionIds, (id) => page.subscribers.get(id)?.budget).filter(
      (budget) => budget !== undefined
    )
  )
  if (!merged || browserScreencastFrameBudgetsEqual(merged, lane.appliedBudget)) {
    return
  }
  lane.appliedBudget = merged
  await (await lane.opened).updateFrameBudget(merged)
}

/** Replays the lane's latest encoded frame to a reused-lane joiner that skipped re-emulation. */
export function replayScreencastLaneFrameToJoiner(
  page: Pick<ActiveBrowserScreencastPage, 'subscribers'>,
  lane: ActiveBrowserScreencastLane,
  subscriptionId: string,
  subscriber: ActiveBrowserScreencastSubscriber
): void {
  if (
    page.subscribers.get(subscriptionId) === subscriber &&
    !subscriber.delivery.hasDeliveredFrame &&
    subscriber.pendingFrame === null &&
    lane.lastFrame !== null
  ) {
    deliverScreencastSubscriberFrame(subscriber, lane.lastFrame)
  }
}

export function clearScreencastPageLanes(lanes: ActiveBrowserScreencastLane[]): void {
  for (const lane of lanes) {
    lane.lastFrame = null
  }
  lanes.length = 0
}

export function retireReconnectedScreencastSubscribers(
  page: ScreencastPageMembers,
  subscriptionId: string,
  pairedDeviceId: string | undefined,
  session: BrowserScreencastSession
): void {
  if (pairedDeviceId === undefined || !page.subscribers.has(subscriptionId)) {
    return
  }
  for (const [candidateId, candidate] of page.subscribers) {
    if (candidateId === subscriptionId) {
      break
    }
    if (candidate.pairedDeviceId === pairedDeviceId) {
      leaveScreencastPage(page, candidateId, session)
    }
  }
}

export function flushScreencastSubscriberPendingFrame(
  page: Pick<ActiveBrowserScreencastPage, 'subscribers'>,
  subscriptionId: string
): void {
  const subscriber = page.subscribers.get(subscriptionId)
  const bytes = subscriber?.pendingFrame
  if (subscriber && bytes) {
    // Replayed delivery is the first evidence that ghost eviction may use.
    deliverScreencastSubscriberFrame(subscriber, bytes)
  }
}
