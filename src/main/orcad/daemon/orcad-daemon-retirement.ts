// Daemons outlive orcad; retire only after their atomic cross-generation census proves no live sessions.
// Busy/unresponsive daemons stay up, and orcad shutdown does not wait indefinitely.
import {
  getDaemonProvider,
  releaseDaemonRetirementFence,
  requestIdleDaemonRetirement
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonIdleRetirementResult } from '../../daemon/providers/adapter/daemon-pty-runtime-state'
import type { OrcadDaemonRetirementVerdict } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'
import { pruneDeadNewerProtocolHolds } from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'

export type OrcadDaemonRetirement = {
  retirement: OrcadDaemonRetirementVerdict
  liveSessions: number | null
  reason: string | null
  /** Whether timed-out work eventually retired the daemon. */
  lateRetirement?: Promise<boolean>
}

/** Daemon terminals and the kept chats still running or holding output (ended records aren't). */
export async function countLiveOrcadDaemonSessions(): Promise<number | null> {
  try {
    const { countLiveOrcadDaemonWork } = await import('../diagnostics/orcad-terminal-census')
    return await countLiveOrcadDaemonWork()
  } catch {
    return null
  }
}

type CloseFinishedOutcome = 'ready' | 'busy' | 'unverifiable'

/** Reclaims ended records only when a fresh authoritative check shows nothing left to keep. */
async function closeFinishedRelaysWhenIdle(signal?: AbortSignal): Promise<CloseFinishedOutcome> {
  if (signal?.aborted) {
    return 'unverifiable'
  }
  const { listDaemonGenerations } = await import('../diagnostics/orcad-terminal-census')
  const generations = await listDaemonGenerations()
  if (!generations || signal?.aborted) {
    return 'unverifiable'
  }
  const sessions = generations.reduce((sum, generation) => sum + generation.sessions.length, 0)
  const recorded = generations.reduce((sum, generation) => sum + generation.liveRelays, 0)
  const endedOnlyRecords = generations.every(
    (generation) => generation.liveRelays === 0 || generation.runningRelays === 0
  )
  if (sessions > 0 || (recorded > 0 && !endedOnlyRecords)) {
    return 'busy'
  }
  if (
    generations.some(
      (generation) => generation.outstandingRelays !== undefined && generation.outstandingRelays > 0
    )
  ) {
    return 'busy'
  }
  if (await pruneDeadNewerProtocolHolds(signal)) {
    return 'unverifiable'
  }
  if (signal?.aborted) {
    return 'unverifiable'
  }
  const mayHaveSeparateRelayDaemon = generations.some(
    (generation) => generation.providerRelay === false
  )
  if (recorded === 0 && !mayHaveSeparateRelayDaemon) {
    return 'ready'
  }
  const { closeFinishedRelays } = await import('./orcad-finished-relays')
  const result = await closeFinishedRelays(generations, undefined, signal)
  if (result.skipped) {
    return result.outstandingCount !== null &&
      result.outstandingCount !== undefined &&
      result.outstandingCount > 0
      ? 'busy'
      : 'unverifiable'
  }
  return result.unproven > 0 ? 'unverifiable' : 'ready'
}

type RetirementPorts = {
  request: typeof requestIdleDaemonRetirement
  releaseFence: typeof releaseDaemonRetirementFence
  countLiveSessions: typeof countLiveOrcadDaemonSessions
  /** Before asking: ended agents' records would otherwise keep the daemon busy for a day. */
  closeFinished: (signal?: AbortSignal) => Promise<CloseFinishedOutcome | void>
  timeoutMs: number
  signal?: AbortSignal
}

const DEFAULT_PORTS: RetirementPorts = {
  request: requestIdleDaemonRetirement,
  releaseFence: releaseDaemonRetirementFence,
  countLiveSessions: countLiveOrcadDaemonSessions,
  closeFinished: closeFinishedRelaysWhenIdle,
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
  const { request, releaseFence, countLiveSessions, closeFinished, timeoutMs, signal } = {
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
  const shouldCloseFinished =
    ports.closeFinished !== undefined ||
    providerRelayRoute() !== null ||
    getDaemonProvider() !== null
  const attempt = shouldCloseFinished
    ? (() => {
        const closeController = new AbortController()
        const onCallerAbort = (): void => closeController.abort()
        signal?.addEventListener('abort', onCallerAbort, { once: true })
        return raceWithTimeoutOrAbort<CloseFinishedOutcome, 'timed-out'>(
          closeFinished(closeController.signal)
            .then((outcome) => outcome ?? ('ready' as const))
            .catch(() => 'unverifiable' as const),
          timeoutMs,
          signal,
          'timed-out'
        )
          .then((step) => {
            signal?.removeEventListener('abort', onCallerAbort)
            if (step === 'timed-out' || step === 'unverifiable' || !ownsFence()) {
              closeController.abort()
              return { state: 'unverifiable' as const }
            }
            if (step === 'busy') {
              return { state: 'busy' as const, liveSessions: null }
            }
            return request()
          })
          .catch(() => {
            signal?.removeEventListener('abort', onCallerAbort)
            closeController.abort()
            return { state: 'unverifiable' as const }
          })
      })()
    : request().catch(() => ({ state: 'unverifiable' as const }))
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
        `${liveSessions} terminal or chat ${liveSessions === 1 ? 'session is' : 'sessions are'} still ` +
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
