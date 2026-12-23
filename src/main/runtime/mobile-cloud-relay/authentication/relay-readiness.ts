import { recordRelayHistory } from '../../../observability/relay-history'
import type { MobileRelayStatus } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import { RelayHttpError } from '../director/relay-http-client'
import { RelayHostProofClockSkewError } from '../control-channel/relay-host-proof'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { connectionFailure } from '../../../network/connection-failure'
import type { RelayControlRecovery } from './relay-coordinated-broker'

// Lowercase reason tokens must form valid relay_<reason> mint-failure codes.
export type RelayUnavailableReason =
  | 'signed_out'
  | 'not_entitled'
  | 'identity_changed'
  | 'rate_limited'
  | 'tls_untrusted'
  | 'connect_timeout'
  | 'proxy_policy_unavailable'
  | 'network'
  | 'clock_skew'
  | 'control_not_active'
  | `director_${'token_exchange' | 'assignment'}_${number}`
  | `control_${string}`

export type RelayUnavailable = {
  reason: RelayUnavailableReason
  retryAt: number | null
  clockOffsetMs?: number
}

const RELAY_CONTROL_MESSAGE = /^relay_(control_[a-z0-9_]{1,60})$/

export function relayUnavailableReasonFor(error: unknown): RelayUnavailableReason {
  if (error instanceof RelayHostProofClockSkewError) {
    return 'clock_skew'
  }
  if (error instanceof RelayHttpError) {
    return error.statusCode === 429
      ? 'rate_limited'
      : `director_${error.operation === 'token-exchange' ? 'token_exchange' : 'assignment'}_${error.statusCode}`
  }
  const failure = connectionFailure(error)
  if (failure) {
    return failure.reason
  }
  const message = error instanceof Error ? RELAY_CONTROL_MESSAGE.exec(error.message) : null
  if (message?.[1] === 'control_closed_4429') {
    return 'rate_limited'
  }
  return message ? `control_${message[1].slice('control_'.length)}` : 'network'
}

// An entitled account read disproves these; connection failures stand until their retry settles.
const ACCOUNT_UNAVAILABLE_REASONS: readonly RelayUnavailableReason[] = [
  'signed_out',
  'not_entitled',
  'identity_changed'
]

export function relayUnavailableAfterEntitledRead(
  unavailable: Omit<RelayUnavailable, 'retryAt'>
): Omit<RelayUnavailable, 'retryAt'> {
  return ACCOUNT_UNAVAILABLE_REASONS.includes(unavailable.reason)
    ? { reason: 'control_not_active' }
    : unavailable
}

export function relayUnavailableFor(error: unknown): Omit<RelayUnavailable, 'retryAt'> {
  return {
    reason: relayUnavailableReasonFor(error),
    ...(error instanceof RelayHostProofClockSkewError ? { clockOffsetMs: error.clockOffsetMs } : {})
  }
}

export function recordRelayUnavailable(
  status: MobileRelayStatus,
  reason: RelayUnavailableReason
): void {
  if (status === 'offline') {
    recordRelayHistory('unavailable', reason)
  }
}

const RATE_LIMIT_FLOOR_BASE_MS = 5_000
const RATE_LIMIT_FLOOR_MAX_MS = 30_000

// Lone 4429 retries immediately; limit-coded/repeated 4429 failures back off 5–30s to escape rate limiting.
export function relayRetryFloorMs(error: unknown, priorAttempts: number): number {
  if (error instanceof RelayHttpError) {
    return error.retryAfterMs ?? 0
  }
  const reason = relayUnavailableReasonFor(error)
  const limitCoded = reason.startsWith('control_error_') && /limit|rate/.test(reason)
  if (!limitCoded && !(reason === 'rate_limited' && priorAttempts > 0)) {
    return 0
  }
  const doublings = Math.max(0, limitCoded ? priorAttempts : priorAttempts - 1)
  return Math.min(RATE_LIMIT_FLOOR_MAX_MS, RATE_LIMIT_FLOOR_BASE_MS * 2 ** doublings)
}

/** 'none' answers at once; 'expedite' also pulls a backed-off attempt forward. */
export type RelayRecoveryWait = 'expedite' | 'wait' | 'none'

// Deadline/fence releases only this waiter, never shared reconnect work.
export class RelayReadinessWaiters {
  private readonly releases = new Set<() => void>()

  hasWaiters(): boolean {
    return this.releases.size > 0
  }

  /** True when work settles first; false on deadline or release. */
  async until(
    work: Promise<unknown> | ((signal: AbortSignal) => Promise<unknown>),
    deadline: number
  ): Promise<boolean> {
    const controller = new AbortController()
    const released = new Error('Relay readiness wait released')
    const release = (): void => controller.abort(released)
    const timer = setTimeout(release, Math.max(0, deadline - Date.now()))
    this.releases.add(release)
    try {
      const pending = typeof work === 'function' ? work(controller.signal) : work
      await waitForPromiseWithSignal(pending, controller.signal)
      return true
    } catch (error) {
      if (error === released) {
        return false
      }
      throw error
    } finally {
      clearTimeout(timer)
      this.releases.delete(release)
    }
  }

  /** Waits out one control recovery attempt; false at once when the next one starts too late. */
  async untilAttempt(
    recovery: RelayControlRecovery,
    deadline: number,
    mode: RelayRecoveryWait
  ): Promise<boolean> {
    if (mode === 'none') {
      return false
    }
    if (mode === 'expedite' && recovery.recoveryRetryAt !== null) {
      recovery.expediteRecovery()
    }
    const nextAttemptAt = recovery.recoveryRetryAt
    if (nextAttemptAt !== null && nextAttemptAt > deadline) {
      return false
    }
    return await this.until((signal) => recovery.recoveryAttemptSettled(signal), deadline)
  }

  async waitForReady(
    waitMs: number,
    throughRecovery: boolean,
    state: {
      isDone: () => boolean
      latestReconcile: () => Promise<void>
      controlRecovery: () => RelayControlRecovery | null | undefined
      retryAt: () => number | null
      retrySettled: () => Promise<void>
    }
  ): Promise<void> {
    const deadline = Date.now() + waitMs
    // Pull a backed-off reconnect forward once per wait, never into a loop against the director.
    let recoveryWait: RelayRecoveryWait = throughRecovery ? 'expedite' : 'none'
    while (!state.isDone()) {
      const pending = state.latestReconcile()
      if (!(await this.until(pending, deadline))) {
        break
      }
      if (pending !== state.latestReconcile()) {
        continue
      }
      const recovery = state.controlRecovery()
      if (recovery?.isRecovering()) {
        if (!(await this.untilAttempt(recovery, deadline, recoveryWait))) {
          break
        }
        recoveryWait = 'wait'
        continue
      }
      const retryAt = state.retryAt()
      if (state.isDone() || retryAt === null || retryAt > deadline) {
        break
      }
      const retried = await this.until(state.retrySettled(), deadline)
      if (!retried || pending === state.latestReconcile()) {
        break
      }
    }
  }

  releaseAll(): void {
    for (const release of this.releases) {
      release()
    }
  }
}

export class RelayUnavailableError extends Error {
  readonly code: string
  readonly clockOffsetMs?: number

  constructor(readonly unavailable: RelayUnavailable) {
    super(`relay_${unavailable.reason}`)
    this.code = this.message
    this.clockOffsetMs = unavailable.clockOffsetMs
  }
}
