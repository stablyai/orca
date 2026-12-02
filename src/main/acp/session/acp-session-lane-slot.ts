import { AcpLoadHistory } from '../history/acp-history-replay'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

const MAX_DEFERRED_CHILD_UPDATES = 32

type LaneSlotLaunch = Pick<AcpStructuredLaunch, 'args' | 'env'> & {
  spec: Pick<AcpStructuredLaunch['spec'], 'observeChildSessions' | 'historyCatchUp'>
}

type PendingChildObserver = {
  launch: LaneSlotLaunch
  lane: AcpStructuredLane
  providerSessionId: string
  now: () => number
}

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional child observer. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private childObserver: AcpChildSessionObserver | null = null
  private pendingObserver: PendingChildObserver | null = null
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
    attaching: boolean
    onReplayOverflow: () => void
    now: () => number
  }): void {
    this.lane = input.lane
    this.reattaching = input.attaching
    this.disposeChildObserver()
    const observerInput: PendingChildObserver = {
      launch: input.launch,
      lane: input.lane,
      providerSessionId: input.providerSessionId,
      now: input.now
    }
    if (input.attaching) {
      this.pendingObserver = observerInput
    } else {
      this.startChildObserver(observerInput)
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
    this.lane?.translator.finishLoad()
    const pending = this.pendingObserver
    this.pendingObserver = null
    const deferred = this.deferredChildUpdates.splice(0)
    if (pending && this.lane === pending.lane) {
      this.startChildObserver(pending)
      for (const update of deferred) {
        this.childObserver?.observeUpdate(update)
      }
    }
    return replayed
  }

  clear(): void {
    this.disposeChildObserver()
    this.lane = null
    this.history = null
  }

  disposeChildObserver(): void {
    this.pendingObserver = null
    this.deferredChildUpdates.length = 0
    this.childObserver?.dispose()
    this.childObserver = null
  }

  dispose(): void {
    this.disposeChildObserver()
    this.lane?.dispose()
    this.early.length = 0
  }

  private startChildObserver(input: PendingChildObserver): void {
    this.childObserver =
      input.launch.spec.observeChildSessions?.({
        launch: input.launch,
        providerSessionId: input.providerSessionId,
        emit: (method, params) => {
          if (this.lane === input.lane && !this.reattaching) {
            input.lane.apply(input.lane.translator.notification(method, params, input.now()))
          }
        },
        now: input.now
      }) ?? null
  }
}
