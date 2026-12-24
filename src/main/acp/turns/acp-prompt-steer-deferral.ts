import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpInFlightTurn } from './acp-structured-turn-settlement'
import type { AcpTurnFlightContext } from './acp-turn-flight-context'

export type AcpPromptSteerDeferral = 'waiting' | 'cancelling'

// Bounded retries when an agent refuses a concurrent steer while waiting on an internal prompt
// or across a stdio race before/after session prompts observe the request.
export const ACP_PROMPT_STEER_RETRY_MS = [250, 1_000, 2_000] as const

/** Holds concurrent prompt steers while the active prompt cannot accept them yet. */
export class AcpPromptSteerDeferralGate {
  private mode: AcpPromptSteerDeferral | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryAttempts = 0

  constructor(
    private readonly deps: {
      isActive: () => boolean
      isEnded: () => boolean
      hasPendingRequests: () => boolean
      onRetryReady: () => void
      onQueueWake?: () => void
    }
  ) {}

  get active(): boolean {
    return this.mode !== null
  }

  defer(reason: AcpPromptSteerDeferral): void {
    if (this.mode === 'cancelling') {
      return
    }
    this.mode = reason
    if (reason === 'cancelling') {
      this.clearTimer()
      return
    }
    this.armRetryIfIdle()
  }

  onPendingRequestsSettled(): void {
    if (this.deps.isEnded() || this.deps.hasPendingRequests()) {
      return
    }
    if (this.mode === 'waiting') {
      this.mode = null
      this.retryAttempts = 0
      this.clearTimer()
    }
    this.deps.onRetryReady()
    this.deps.onQueueWake?.()
  }

  reset(): void {
    this.mode = null
    this.retryAttempts = 0
    this.clearTimer()
  }

  private armRetryIfIdle(): void {
    if (
      this.retryTimer !== null ||
      this.deps.hasPendingRequests() ||
      this.retryAttempts >= ACP_PROMPT_STEER_RETRY_MS.length
    ) {
      return
    }
    const delay = ACP_PROMPT_STEER_RETRY_MS[this.retryAttempts]!
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (
        this.mode !== 'waiting' ||
        this.deps.isEnded() ||
        !this.deps.isActive() ||
        this.deps.hasPendingRequests()
      ) {
        return
      }
      this.retryAttempts += 1
      this.mode = null
      this.deps.onRetryReady()
      this.deps.onQueueWake?.()
    }, delay)
    this.retryTimer.unref?.()
  }

  private clearTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}

export function createAcpPromptSteerDeferral(
  ctx: AcpTurnFlightContext,
  flight: { readonly active: AcpInFlightTurn | null; readonly queueBoundary: { sync(): void } }
): AcpPromptSteerDeferralGate {
  return new AcpPromptSteerDeferralGate({
    isActive: () => flight.active !== null,
    isEnded: () => ctx.isEnded(),
    hasPendingRequests: () => ctx.deps.hasPendingRequests?.() === true,
    onRetryReady: () => {
      if (!ctx.steerCancel.is('recycling')) {
        ctx.advanceSteers()
      }
      ctx.notifyIdle(false)
      flight.queueBoundary.sync()
    },
    onQueueWake: () => ctx.deps.onQueueBoundary?.()
  })
}

export function tryDeferAcpPromptSteer(
  ctx: AcpTurnFlightContext,
  active: AcpInFlightTurn | null,
  gate: AcpPromptSteerDeferralGate,
  entry: AcpInFlightTurn,
  error: AcpAgentError
): boolean {
  const reason = ctx.deps.dialect?.deferPromptSteer?.(error)
  if (!reason || !active || ctx.isEnded() || ctx.stopCancel() !== null || !ctx.requeueSteer) {
    return false
  }
  ctx.requeueSteer(entry.send)
  gate.defer(reason)
  return true
}
