import type { StructuredAgentSessionReadingControl } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { AcpLoadHistory } from '../history/acp-history-replay'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

const MAX_DEFERRED_CHILD_UPDATES = 32

export function createAcpReadingControl(
  connection: { pauseReading(): void; resumeReading(): void },
  lane: Pick<AcpStructuredLane, 'retry'>,
  setReadingPaused?: (paused: boolean) => void
): StructuredAgentSessionReadingControl {
  return {
    pauseReading: () => {
      connection.pauseReading()
      setReadingPaused?.(true)
    },
    resumeReading: () => {
      connection.resumeReading()
      setReadingPaused?.(false)
      lane.retry()
    }
  }
}

type LaneSlotLaunch = Pick<AcpStructuredLaunch, 'args' | 'env'> & {
  spec: Pick<AcpStructuredLaunch['spec'], 'observeChildSessions' | 'historyCatchUp'>
}

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional child observer. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private childObserver: AcpChildSessionObserver | null = null
  private unbindLaneBackpressure: (() => void) | null = null
  private readingPaused = false
  private laneBackpressured = false
  private observerPaused = false
  private disposed = false
  private readonly deferredChildUpdates: unknown[] = []
  private readonly early: (() => void)[] = []

  whenReady(deliver: () => void): void {
    if (this.disposed) {
      return
    }
    if (this.lane) {
      deliver()
    } else if (this.early.length < 2_048) {
      this.early.push(deliver)
    }
  }

  open(input: {
    launch: LaneSlotLaunch
    lane: AcpStructuredLane
    providerSessionId: string
    attaching: boolean
    onReplayOverflow: () => void
    onChildNotification?: () => void
    now: () => number
  }): void {
    if (this.disposed) {
      return
    }
    this.lane = input.lane
    this.reattaching = input.attaching
    this.disposeChildObserver()
    this.laneBackpressured = input.lane.backpressure.isBackpressured
    this.unbindLaneBackpressure = input.lane.backpressure.onChange((backpressured) => {
      if (this.lane !== input.lane) {
        return
      }
      this.laneBackpressured = backpressured
      this.syncChildObserverPause()
    })
    // Construct immediately so initial cursors seed at attach start; emission waits for finishLoad.
    this.childObserver =
      input.launch.spec.observeChildSessions?.({
        launch: input.launch,
        providerSessionId: input.providerSessionId,
        emit: (method, params) => {
          if (this.lane === input.lane && !this.reattaching) {
            input.lane.apply(input.lane.translator.notification(method, params, input.now()))
            input.onChildNotification?.()
          }
        },
        now: input.now,
        deferred: input.attaching
      }) ?? null
    this.observerPaused = this.readingPaused || this.laneBackpressured
    if (this.observerPaused) {
      this.childObserver?.pause?.()
    }
    // What the agent replays is kept for catch-up, never written as it arrives.
    this.history =
      input.attaching && input.launch.spec.historyCatchUp
        ? new AcpLoadHistory(input.providerSessionId, input.onReplayOverflow)
        : null
    if (input.attaching) {
      input.lane.translator.beginLoad()
    }
    for (const deliver of this.early.splice(0)) {
      if (this.disposed || this.lane !== input.lane) {
        break
      }
      deliver()
    }
  }

  setReadingPaused(paused: boolean): void {
    if (this.disposed) {
      return
    }
    this.readingPaused = paused
    this.syncChildObserverPause()
  }

  observeChildUpdate(update: unknown, isReplay = false): void {
    if (isReplay || this.disposed) {
      return
    }
    if (this.reattaching) {
      if (this.deferredChildUpdates.length < MAX_DEFERRED_CHILD_UPDATES) {
        this.deferredChildUpdates.push(update)
      }
      return
    }
    this.childObserver?.observeUpdate(update)
  }

  finishLoad() {
    if (this.disposed) {
      return null
    }
    this.reattaching = false
    const replayed = this.history?.frames() ?? null
    this.history = null
    // Exit load mode before starting the observer so synchronous emissions are not dropped.
    const finished = this.lane?.translator.finishLoad()
    if (finished && finished.length > 0) {
      this.lane?.apply(finished)
    }
    this.childObserver?.start?.()
    for (const update of this.deferredChildUpdates.splice(0)) {
      this.childObserver?.observeUpdate(update)
    }
    return replayed
  }

  clear(): void {
    this.lane = null
    this.reattaching = false
    this.history = null
    this.disposeChildObserver()
  }

  disposeChildObserver(): void {
    const observer = this.childObserver
    this.childObserver = null
    this.unbindLaneBackpressure?.()
    this.unbindLaneBackpressure = null
    this.laneBackpressured = false
    this.observerPaused = false
    this.deferredChildUpdates.length = 0
    observer?.dispose()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.readingPaused = false
    const lane = this.lane
    this.early.length = 0
    try {
      this.clear()
    } finally {
      lane?.dispose()
    }
  }

  private syncChildObserverPause(): void {
    const paused = this.readingPaused || this.laneBackpressured
    if (paused === this.observerPaused) {
      return
    }
    this.observerPaused = paused
    if (paused) {
      this.childObserver?.pause?.()
    } else {
      this.childObserver?.resume?.()
    }
  }
}
