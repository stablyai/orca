// Daemons outlive orcad; retire only after their atomic cross-generation census proves no live sessions.
// Busy/unresponsive daemons stay up, and orcad shutdown does not wait indefinitely.
import {
  getDaemonProvider,
  releaseDaemonRetirementFence,
  requestIdleDaemonRetirement
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { CLEAN_DISCONNECT_PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { listOrcadDaemonWork } from '../diagnostics/orcad-terminal-census'
import { listOrcadRelays, reclaimFinishedOrcadRelays } from './orcad-finished-relays'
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
  const provider = getDaemonProvider()
  const work = provider ? await listOrcadDaemonWork(provider) : null
  try {
    return work?.isCurrent() ? work.terminalCount + work.liveRelays : null
  } finally {
    work?.release()
  }
}

async function requestManagedIdleRetirement(
  timeoutMs: number,
  abort: AbortSignal | undefined,
  ownsAttempt: () => boolean
): Promise<DaemonIdleRetirementResult> {
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = abort ? AbortSignal.any([abort, deadline]) : deadline
  const deadlineMs = Date.now() + timeoutMs
  const provider = getDaemonProvider()
  const work = provider ? await listOrcadDaemonWork(provider, deadlineMs, signal) : null
  try {
    const canDispatch = (): boolean => Boolean(work?.isCurrent() && ownsAttempt())
    if (!work || !canDispatch()) {
      return { state: 'unverifiable' }
    }
    const liveSessions = work.terminalCount + work.liveRelays
    if (liveSessions > 0) {
      return { state: 'busy', liveSessions }
    }
    if (
      work.installed.some(
        ({ adapter }) => adapter.protocolVersion < CLEAN_DISCONNECT_PROTOCOL_VERSION
      )
    ) {
      return { state: 'unsupported' }
    }
    if (work.retained.length > 0 || work.installed.some(({ instance }) => !instance)) {
      return { state: 'unverifiable' }
    }
    const reclaimed = await Promise.all(
      work.installed.map(async ({ adapter, instance, recorded }) => {
        if (recorded === 0) {
          return true
        }
        const client = adapter.getProviderRelayClient()
        if (!client || !instance) {
          return false
        }
        const listing = await listOrcadRelays(client, instance, deadlineMs, signal).catch(
          () => null
        )
        return (
          listing !== null &&
          ownsAttempt() &&
          (await reclaimFinishedOrcadRelays(
            client,
            instance,
            listing,
            deadlineMs,
            signal,
            ownsAttempt
          ))
        )
      })
    )
    if (!reclaimed.every(Boolean) || !canDispatch()) {
      return { state: 'unverifiable' }
    }
    const result = await requestIdleDaemonRetirement(
      work.instances,
      () => !signal.aborted && ownsAttempt() && work.coversOwnedStarts(true)
    )
    // An accepted start's receipt does not authorize replacing an uncovered owner.
    return result.state === 'retiring' && !work.coversOwnedStarts()
      ? { state: 'unverifiable' }
      : result
  } finally {
    work?.release()
  }
}

type RetirementPorts = {
  request: () => Promise<DaemonIdleRetirementResult>
  releaseFence: typeof releaseDaemonRetirementFence
  countLiveSessions: typeof countLiveOrcadDaemonSessions
  timeoutMs: number
  signal?: AbortSignal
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
  const {
    request,
    signal,
    releaseFence = releaseDaemonRetirementFence,
    countLiveSessions = countLiveOrcadDaemonSessions,
    timeoutMs: delay = ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS
  } = ports
  const timeoutMs = delay >= 1 && delay <= 2_147_483_647 ? Math.trunc(delay) : 1
  if (signal?.aborted) {
    return {
      retirement: 'unverifiable',
      liveSessions: null,
      reason: 'The host could not prove the daemon idle before shutdown continued.'
    }
  }
  const attemptId = ++latestRetirementAttempt
  const ownsFence = (): boolean => !signal?.aborted && attemptId === latestRetirementAttempt
  const attempt = (request?.() ?? requestManagedIdleRetirement(timeoutMs, signal, ownsFence)).catch(
    () => ({ state: 'unverifiable' as const })
  )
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
      : ports.request || ports.countLiveSessions
        ? await raceWithTimeoutOrAbort(countLiveSessions(), timeoutMs, signal, null)
        : null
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
        `${liveSessions} ${liveSessions === 1 ? 'session is' : 'sessions are'} still ` +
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
        : 'The host could not confirm daemon retirement.'
  }
}
