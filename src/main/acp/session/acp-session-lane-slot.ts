import type { StructuredAgentSessionReadingControl } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { AcpLoadHistory } from '../history/acp-history-replay'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver } from '../launch/acp-launch-contract'
import type { AcpSessionActivityObserver } from '../launch/acp-session-activity-observer'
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
  spec: Pick<
    AcpStructuredLaunch['spec'],
    'observeChildSessions' | 'observeSessionActivity' | 'historyCatchUp'
  >
}

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional child observer. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private childObserver: AcpChildSessionObserver | null = null
  private activityObserver: AcpSessionActivityObserver | null = null
  private unbindLaneBackpressure: (() => void) | null = null
  private unbindLaneTurnChange: (() => void) | null = null
  private unbindLaneSubstantiveOutput: (() => void) | null = null
  private readingPaused = false
  private laneBackpressured = false
  private observerPaused = false
  private readonly deferredChildUpdates: unknown[] = []
  private readonly early: (() => void)[] = []

  whenReady(deliver: () => void): void {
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
    pid?: () => number | undefined
    attaching: boolean
    onReplayOverflow: () => void
    now: () => number
  }): void {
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
    const emit = (method: string, params: unknown): void => {
      if (this.lane === input.lane && !this.reattaching) {
        input.lane.apply(input.lane.translator.notification(method, params, input.now()))
      }
    }
    // Construct immediately so initial cursors seed at attach start; emission waits for finishLoad.
    this.childObserver =
      input.launch.spec.observeChildSessions?.({
        launch: input.launch,
        providerSessionId: input.providerSessionId,
        emit,
        now: input.now,
        deferred: input.attaching
      }) ?? null
    this.activityObserver =
      input.launch.spec.observeSessionActivity?.({
        launch: input.launch,
        providerSessionId: input.providerSessionId,
        pid: input.pid ?? (() => undefined),
        emit,
        now: input.now,
        deferred: input.attaching
      }) ?? null
    if (this.activityObserver?.onTurnChange) {
      const onTurnChange = this.activityObserver.onTurnChange
      this.unbindLaneTurnChange = input.lane.onTurnChange((turnId) => {
        if (this.lane === input.lane) {
          onTurnChange(turnId)
        }
      })
    }
    if (this.activityObserver?.onSubstantiveOutput) {
      const onSubstantiveOutput = this.activityObserver.onSubstantiveOutput
      this.unbindLaneSubstantiveOutput = input.lane.translator.failures.onSubstantiveOutput(() => {
        if (this.lane === input.lane) {
          onSubstantiveOutput()
        }
      })
    }
    this.observerPaused = this.readingPaused || this.laneBackpressured
    if (this.observerPaused) {
      this.childObserver?.pause?.()
      this.activityObserver?.pause?.()
    }
    // What the agent replays is kept for catch-up, never written as it arrives.
    this.history =
      input.attaching && input.launch.spec.historyCatchUp
        ? new AcpLoadHistory(input.providerSessionId, input.onReplayOverflow)
        : null
    if (input.attaching) {
      input.lane.translator.beginLoad()
    }
    this.early.splice(0).forEach((deliver) => deliver())
  }

  setReadingPaused(paused: boolean): void {
    this.readingPaused = paused
    this.syncChildObserverPause()
  }

  observeChildUpdate(update: unknown, isReplay = false): void {
    if (isReplay) {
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
    this.reattaching = false
    const replayed = this.history?.frames() ?? null
    this.history = null
    // Exit load mode before starting the observer so synchronous emissions are not dropped.
    const finished = this.lane?.translator.finishLoad()
    if (finished && finished.length > 0) {
      this.lane?.apply(finished)
    }
    this.childObserver?.start?.()
    this.activityObserver?.start?.()
    for (const update of this.deferredChildUpdates.splice(0)) {
      this.childObserver?.observeUpdate(update)
    }
    return replayed
  }

  clear(): void {
    this.disposeChildObserver()
    this.lane = null
    this.history = null
  }

  disposeChildObserver(): void {
    this.unbindLaneBackpressure?.()
    this.unbindLaneBackpressure = null
    this.unbindLaneTurnChange?.()
    this.unbindLaneTurnChange = null
    this.unbindLaneSubstantiveOutput?.()
    this.unbindLaneSubstantiveOutput = null
    this.laneBackpressured = false
    this.observerPaused = false
    this.deferredChildUpdates.length = 0
    this.childObserver?.dispose()
    this.childObserver = null
    this.activityObserver?.dispose()
    this.activityObserver = null
  }

  dispose(): void {
    this.readingPaused = false
    this.disposeChildObserver()
    this.lane?.dispose()
    this.early.length = 0
  }

  private syncChildObserverPause(): void {
    const paused = this.readingPaused || this.laneBackpressured
    if (paused === this.observerPaused) {
      return
    }
    this.observerPaused = paused
    if (paused) {
      this.childObserver?.pause?.()
      this.activityObserver?.pause?.()
    } else {
      this.childObserver?.resume?.()
      this.activityObserver?.resume?.()
    }
  }
}
