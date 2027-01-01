import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionReadingControl } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import { AcpLoadHistory } from '../history/acp-history-replay'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver, AcpTurnRetryObserver } from '../launch/acp-launch-observers'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import { ACP_SUBSTANTIVE_UPDATES } from '../timeline/acp-session-update'

const MAX_DEFERRED_CHILD_UPDATES = 32

function isRetryProgressUpdate(update: SessionUpdate): boolean {
  if (update.sessionUpdate === 'user_message_chunk') {
    return false
  }
  if (
    update.sessionUpdate === 'agent_message_chunk' ||
    update.sessionUpdate === 'agent_thought_chunk'
  ) {
    return update.content.type !== 'text' || update.content.text.length > 0
  }
  return (
    ACP_SUBSTANTIVE_UPDATES.includes(update.sessionUpdate) || update.sessionUpdate === 'plan_update'
  )
}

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
  cwd?: string
  spec: Pick<
    AcpStructuredLaunch['spec'],
    'observeChildSessions' | 'observeTurnRetries' | 'historyCatchUp'
  >
}

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional observers. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private retryObserver: AcpTurnRetryObserver | null = null
  private retryObserverTurnId: string | null = null
  private startRetryObserverForOpenTurn: (() => void) | null = null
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

  helperBackgroundCommand = (): { running: boolean; endedAt?: number } | undefined =>
    this.childObserver?.helperBackgroundCommand?.()

  open(input: {
    setActivity?: ProviderTimelineSink['setActivity']
    pid?: number
    launch: LaneSlotLaunch
    lane: AcpStructuredLane
    providerSessionId: string
    attaching: boolean
    reopening?: boolean
    carriedChildIds?: readonly string[]
    onReplayOverflow: () => void
    onChildNotification?: () => void
    now: () => number
  }): void {
    // Clear any visible retry hint before switching away from the previous lane.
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
        isParentTurnOpen: () => input.lane.openTurnId !== null,
        onBackgroundCommandsStopped: (stoppedAt) => {
          if (this.lane !== input.lane || this.reattaching) {
            return
          }
          const tasks = input.lane.translator.backgroundTasks
          const events = tasks.stopLiveCommands(input.providerSessionId, stoppedAt, input.now())
          if (events.length > 0) {
            input.lane.apply(events)
            input.onChildNotification?.()
          }
        },
        deferred: input.attaching,
        reopening: input.reopening ?? input.attaching,
        carriedChildIds: input.carriedChildIds
      }) ?? null
    input.lane.onBackgroundCommandsChanged = this.childObserver?.observeBackgroundCommands
    const { lane, launch, providerSessionId, pid, setActivity, now } = input
    const observeRetries = launch.spec.observeTurnRetries
    if (observeRetries && setActivity) {
      const startForOpenTurn = (): void => {
        const turnId = lane.openTurnId
        if (
          !turnId ||
          this.lane !== lane ||
          this.reattaching ||
          this.startRetryObserverForOpenTurn !== startForOpenTurn
        ) {
          return
        }
        if (this.retryObserver && this.retryObserverTurnId === turnId) {
          return
        }
        this.disposeRetryObserver()
        let observer: AcpTurnRetryObserver | null = null
        observer = observeRetries({
          launch,
          providerSessionId,
          pid,
          now,
          publish: (activity) => {
            if (
              observer !== null &&
              this.lane === lane &&
              this.retryObserver === observer &&
              (activity === null || lane.openTurnId === turnId)
            ) {
              const turnStillOpen = lane.openTurnId === turnId
              if (turnStillOpen) {
                lane.translator.setRetryActivityActive(activity !== null)
                if (activity !== null) {
                  lane.dropPendingPassiveActivities()
                }
              }
              setActivity(activity ? { ...activity, turnId } : null)
              if (activity === null && turnStillOpen) {
                const wait = lane.translator.syncBackgroundWait()
                if (wait.length > 0) {
                  lane.apply(wait)
                }
              }
            }
          }
        })
        this.retryObserver = observer
        this.retryObserverTurnId = observer ? turnId : null
        if (observer) {
          void lane.whenTurnLeaves(turnId).then(() => {
            if (this.retryObserver === observer) {
              this.disposeRetryObserver()
            }
          })
        }
      }
      this.startRetryObserverForOpenTurn = startForOpenTurn
      lane.onTurnOpened(startForOpenTurn)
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
        isRetryProgressUpdate(notification.update)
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
    this.startRetryObserverForOpenTurn?.()
    return replayed
  }

  clear(): void {
    this.disposeChildObserver()
    this.lane = null
    this.history = null
  }

  private disposeRetryObserver(): void {
    const current = this.retryObserver
    if (!current) {
      return
    }
    try {
      current.dispose()
    } finally {
      if (this.retryObserver === current) {
        this.retryObserver = null
        this.retryObserverTurnId = null
      }
    }
  }

  disposeChildObserver(): void {
    this.unbindLaneBackpressure?.()
    this.unbindLaneBackpressure = null
    this.laneBackpressured = false
    this.observerPaused = false
    this.deferredChildUpdates.length = 0
    this.startRetryObserverForOpenTurn = null
    this.disposeRetryObserver()
    if (this.lane) {
      this.lane.onBackgroundCommandsChanged = undefined
    }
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
