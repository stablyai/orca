import type { AcpSteerReadPoint } from './acp-steer-read-point'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

/** Short settle delay after `usage_update` so pre-tool narration's immediate `tool_call` cancels
 *  the boundary before a queued follow-up drains. Matches `DEFERRED_SETTLED_DELAY_MS`. */
export const ACP_QUEUE_BOUNDARY_SETTLE_MS = 150

/** Tracks when a prompt-steering, step-bounded agent is settled at a model-step boundary while
 *  live background work keeps `session/prompt` open. */
export class AcpQueueBoundary {
  private timer: ReturnType<typeof setTimeout> | null = null
  private immediate: ReturnType<typeof setImmediate> | null = null
  private settledFlag = false
  private holdingWork = false

  constructor(
    private readonly ctx: AcpTurnFlightContext,
    private readonly readPoint: AcpSteerReadPoint,
    private readonly flight: {
      readonly active: unknown
      canPromptSteer(): boolean
      readonly steering: readonly unknown[]
    }
  ) {}

  /** True while live background work keeps this prompt open on a step-bounded dialect, so queued
   *  follow-ups drain at the model-step boundary and later mail stays behind them. */
  get hasWork(): boolean {
    if (
      this.ctx.deps.dialect?.usageEndsModelStep !== true ||
      this.ctx.deps.dialect?.modelCommand !== undefined ||
      !this.flight.canPromptSteer()
    ) {
      return false
    }
    const translator = this.ctx.deps.lane.translator
    return (
      this.readPoint.hasPriorStepRunningCall ||
      translator.backgroundTasks.hasLiveRunning ||
      translator.subagents.hasOpen ||
      translator.children.hasActiveCalls()
    )
  }

  /** Current queue-boundary state for automatic queue selection. */
  get state(): 'drain' | 'hold' | undefined {
    const holdsWork = this.hasWork
    return this.settledFlag && this.candidate(holdsWork) ? 'drain' : holdsWork ? 'hold' : undefined
  }

  /** Re-evaluates the boundary; arms a one-shot settle timer on entry and cancels immediately on activity. */
  sync(): void {
    const holdsWork = this.hasWork
    const releasedHold = this.holdingWork && !holdsWork && this.flight.active !== null
    this.holdingWork = holdsWork
    if (!this.candidate(holdsWork)) {
      this.clear()
      if (releasedHold) {
        // Defer past lane.apply so mail waiting behind a queued card wakes once background work ends.
        queueMicrotask(() => {
          if (!this.ctx.isEnded()) {
            this.ctx.deps.onQueueBoundary?.()
          }
        })
      }
      return
    }
    if (this.settledFlag || this.timer !== null || this.immediate !== null) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.candidate(this.hasWork)) {
        return
      }
      // Confirm after the I/O poll phase so an already-buffered tool_call cancels first.
      this.immediate = setImmediate(() => {
        this.immediate = null
        if (!this.candidate(this.hasWork)) {
          return
        }
        this.settledFlag = true
        this.ctx.deps.onQueueBoundary?.()
      })
      this.immediate.unref?.()
    }, ACP_QUEUE_BOUNDARY_SETTLE_MS)
    this.timer.unref?.()
  }

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.immediate !== null) {
      clearImmediate(this.immediate)
      this.immediate = null
    }
    this.settledFlag = false
  }

  reset(): void {
    this.clear()
    this.holdingWork = false
  }

  private candidate(holdsWork: boolean): boolean {
    return (
      holdsWork &&
      !this.ctx.holdsSteers() &&
      this.flight.steering.length === 0 &&
      this.readPoint.atQueueBoundary
    )
  }
}
