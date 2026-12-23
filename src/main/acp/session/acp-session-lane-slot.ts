import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { AcpTurnRetryObserverFactory } from '../launch/acp-launch-observers'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import type { SessionNotification } from '../generated/acp-protocol.generated'
import { ACP_SUBSTANTIVE_UPDATES } from '../timeline/acp-session-update'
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

type LaneSlotLaunch = Pick<AcpStructuredLaunch, 'args' | 'env' | 'sessionStoreArgs'> & {
  spec: Pick<
    AcpStructuredLaunch['spec'],
    'observeChildSessions' | 'observeTurnRetries' | 'historyCatchUp'
  >
}

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional child observer. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private retryObserver: ReturnType<AcpTurnRetryObserverFactory> = null
  private childObserver: AcpChildSessionObserver | null = null
  private unbindLaneBackpressure: (() => void) | null = null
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
    setActivity?: ProviderTimelineSink['setActivity']
    launch: LaneSlotLaunch
    lane: AcpStructuredLane
    providerSessionId: string
    attaching: boolean
    onReplayOverflow: () => void
    onChildNotification?: () => void
    now: () => number
  }): void {
    // Let the previous observer clear its hint while it still owns the live turn.
    this.disposeChildObserver()
    this.lane = input.lane
    this.reattaching = input.attaching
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
    const { lane, launch, setActivity } = input
    const observe = launch.spec.observeTurnRetries
    if (observe && setActivity) {
      lane.onTurnOpened(() => {
        const turnId = lane.openTurnId
        if (!turnId || this.lane !== lane || this.reattaching) {
          return
        }
        this.retryObserver?.dispose()
        const observer = observe({
          launch,
          publish: (activity) => {
            if (
              this.lane === lane &&
              lane.openTurnId === turnId &&
              this.retryObserver === observer
            ) {
              setActivity(activity ? { ...activity, turnId } : null)
            }
          }
        })
        this.retryObserver = observer
        if (observer) {
          void lane.whenTurnLeaves(turnId).then(() => {
            if (this.retryObserver === observer) {
              observer.dispose()
              this.retryObserver = null
            }
          })
        }
      })
    }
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
    this.early.splice(0).forEach((deliver) => deliver())
  }

  setReadingPaused(paused: boolean): void {
    this.readingPaused = paused
    this.syncChildObserverPause()
  }

  observeUpdate(notification: SessionNotification): boolean {
    const isReplay =
      acpNotificationEnvelopeSchema.safeParse(notification).data?._meta?.isReplay === true
    if (!isReplay) {
      this.observeChildUpdate(notification.update)
      if (
        this.retryObserver &&
        notification.sessionId === this.lane?.translator.providerSessionId &&
        ACP_SUBSTANTIVE_UPDATES.includes(notification.update.sessionUpdate)
      ) {
        this.retryObserver.progress()
      }
    }
    return isReplay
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
    this.laneBackpressured = false
    this.observerPaused = false
    this.deferredChildUpdates.length = 0
    this.retryObserver?.dispose()
    this.retryObserver = null
    this.childObserver?.dispose()
    this.childObserver = null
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
    } else {
      this.childObserver?.resume?.()
    }
  }
}
