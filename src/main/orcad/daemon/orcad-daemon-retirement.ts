// Daemons outlive orcad; retire only after their atomic cross-generation census proves no live sessions.
// Busy/unresponsive daemons stay up, and orcad shutdown does not wait indefinitely.
import {
  countLiveDaemonSessionsAndRelays,
  releaseDaemonRetirementFence,
  requestIdleDaemonRetirement
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonIdleRetirementResult } from '../../daemon/providers/adapter/daemon-pty-runtime-state'
import type { OrcadDaemonRetirementVerdict } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'

export type OrcadDaemonRetirement = {
  retirement: OrcadDaemonRetirementVerdict
  liveSessions: number | null
  reason: string | null
  /** Whether timed-out work eventually retired the daemon. */
  lateRetirement?: Promise<boolean>
}

export async function countLiveOrcadDaemonSessions(): Promise<number | null> {
  try {
    return await countLiveDaemonSessionsAndRelays()
  } catch {
    return null
  }
}

type RetirementPorts = {
  request: typeof requestIdleDaemonRetirement
  releaseFence: typeof releaseDaemonRetirementFence
  countLiveSessions: typeof countLiveOrcadDaemonSessions
  timeoutMs: number
  signal?: AbortSignal
}

const DEFAULT_PORTS: RetirementPorts = {
  request: requestIdleDaemonRetirement,
  releaseFence: releaseDaemonRetirementFence,
  countLiveSessions: countLiveOrcadDaemonSessions,
  timeoutMs: ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS
}

let latestRetirementAttempt = 0

function raceWithTimeoutOrAbort<T, F>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  fallback: F
): Promise<T | F> {
  if (signal?.aborted) {
    return Promise.resolve(fallback)
  }
  return new Promise<T | F>((resolve) => {
    let settled = false
    const finish = (value: T | F): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => finish(fallback)
    const timer = setTimeout(() => finish(fallback), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(value),
      () => finish(fallback)
    )
  })
}

export async function retireOrcadDaemonIfIdle(
  ports: Partial<RetirementPorts> = {}
): Promise<OrcadDaemonRetirement> {
  const { request, releaseFence, countLiveSessions, timeoutMs, signal } = {
    ...DEFAULT_PORTS,
    ...ports
  }
  if (signal?.aborted) {
    return {
      retirement: 'unverifiable',
      liveSessions: null,
      reason: 'The host could not prove the daemon idle before shutdown continued.'
    }
  }
  const attemptId = ++latestRetirementAttempt
  const ownsFence = (): boolean => !signal?.aborted && attemptId === latestRetirementAttempt
  const attempt = request().catch(() => ({ state: 'unverifiable' as const }))
  const result = await raceWithTimeoutOrAbort<DaemonIdleRetirementResult, { state: 'timed-out' }>(
    attempt,
    timeoutMs,
    signal,
    { state: 'timed-out' }
  )
  // Keep admission fenced while retirement is pending; reopen only after a definitive late refusal.
  const lateRetirement =
    result.state === 'timed-out'
      ? attempt.then((late) => {
          if (late.state !== 'retiring' && ownsFence()) {
            releaseFence()
          }
          return late.state === 'retiring'
        })
      : undefined
  if (signal?.aborted) {
    return {
      retirement: 'unverifiable',
      liveSessions: null,
      ...(lateRetirement ? { lateRetirement } : {}),
      reason: 'The host could not prove the daemon idle before shutdown continued.'
    }
  }
  if (result.state === 'retiring') {
    return { retirement: 'retired', liveSessions: 0, reason: null }
  }
  // Surviving daemons must resume terminal admission once retirement is definitively refused.
  if (result.state !== 'timed-out' && ownsFence()) {
    releaseFence()
  }
  const liveSessions =
    result.state === 'busy' && result.liveSessions !== null
      ? result.liveSessions
      : await raceWithTimeoutOrAbort(countLiveSessions(), timeoutMs, signal, null)
  if (signal?.aborted) {
    return {
      retirement: 'unverifiable',
      liveSessions: null,
      ...(lateRetirement ? { lateRetirement } : {}),
      reason: 'The host could not prove the daemon idle before shutdown continued.'
    }
  }
  if (liveSessions !== null && liveSessions > 0) {
    return {
      retirement: 'live',
      liveSessions,
      reason:
        `${liveSessions} terminal ${liveSessions === 1 ? 'session is' : 'sessions are'} still ` +
        'live, so the daemon stays up and keeps them.'
    }
  }
  return {
    retirement: 'unverifiable',
    liveSessions,
    ...(lateRetirement ? { lateRetirement } : {}),
    reason:
      result.state === 'unsupported'
        ? 'The terminal daemon predates idle retirement, so it was left running.'
        : 'The host could not prove the daemon idle, so it was left running.'
  }
}
