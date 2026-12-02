import { AcpLoadHistory } from '../history/acp-history-replay'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'

/** Holds the active lane, its reattach history buffer, pre-lane queue, and optional child observer. */
export class AcpSessionLaneSlot {
  lane: AcpStructuredLane | null = null
  reattaching = false
  history: AcpLoadHistory | null = null
  private childObserver: AcpChildSessionObserver | null = null
  private readonly early: (() => void)[] = []

  whenReady(deliver: () => void): void {
    if (this.lane) {
      deliver()
    } else if (this.early.length < 2_048) {
      this.early.push(deliver)
    }
  }

  open(input: {
    launch: AcpStructuredLaunch
    lane: AcpStructuredLane
    providerSessionId: string
    attaching: boolean
    onReplayOverflow: () => void
    now: () => number
  }): void {
    this.lane = input.lane
    this.reattaching = input.attaching
    this.disposeChildObserver()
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

  observeChildUpdate(update: unknown): void {
    if (!this.reattaching) {
      this.childObserver?.observeUpdate(update)
    }
  }

  finishLoad() {
    this.reattaching = false
    const replayed = this.history?.frames() ?? null
    this.history = null
    return replayed
  }

  clear(): void {
    this.disposeChildObserver()
    this.lane = null
    this.history = null
  }

  disposeChildObserver(): void {
    this.childObserver?.dispose()
    this.childObserver = null
  }

  dispose(): void {
    this.disposeChildObserver()
    this.lane?.dispose()
    this.early.length = 0
  }
}
