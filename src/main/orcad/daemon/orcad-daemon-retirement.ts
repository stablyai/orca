// Daemons outlive orcad; retire only after their atomic cross-generation census proves no live sessions.
// Busy/unresponsive daemons stay up, and orcad shutdown does not wait indefinitely.
import {
  releaseDaemonRetirementFence,
  requestIdleDaemonRetirement
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonIdleRetirementResult } from '../../daemon/providers/adapter/daemon-pty-runtime-state'
import type { OrcadDaemonRetirementVerdict } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS } from '../host-lifecycle/managed-stop/orcad-stop-deadlines'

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

/** Nothing left to keep: the ended agents' records go now, as retiring would take them anyway. */
async function closeFinishedRelaysWhenIdle(): Promise<void> {
  if ((await countLiveOrcadDaemonSessions()) === 0) {
    const { closeFinishedRelays } = await import('./orcad-finished-relays')
    await closeFinishedRelays()
  }
}

type RetirementPorts = {
  request: typeof requestIdleDaemonRetirement
  releaseFence: typeof releaseDaemonRetirementFence
  countLiveSessions: typeof countLiveOrcadDaemonSessions
  /** Before asking: ended agents' records would otherwise keep the daemon busy for a day. */
  closeFinished: () => Promise<void>
  timeoutMs: number
}

const DEFAULT_PORTS: RetirementPorts = {
  request: requestIdleDaemonRetirement,
  releaseFence: releaseDaemonRetirementFence,
  countLiveSessions: countLiveOrcadDaemonSessions,
  closeFinished: closeFinishedRelaysWhenIdle,
  timeoutMs: ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS
}

export async function retireOrcadDaemonIfIdle(
  ports: Partial<RetirementPorts> = {}
): Promise<OrcadDaemonRetirement> {
  const { request, releaseFence, countLiveSessions, closeFinished, timeoutMs } = {
    ...DEFAULT_PORTS,
    ...ports
  }
  const attempt = withTimeout(
    closeFinished().catch(() => {}),
    timeoutMs,
    undefined
  )
    .then(() => request())
    .catch(() => ({ state: 'unverifiable' as const }))
  const result = await withTimeout<DaemonIdleRetirementResult | { state: 'timed-out' }>(
    attempt,
    timeoutMs,
    { state: 'timed-out' }
  )
  // Keep admission fenced while retirement is pending; reopen only after a definitive late refusal.
  const lateRetirement =
    result.state === 'timed-out'
      ? attempt.then((late) => {
          if (late.state !== 'retiring') {
            releaseFence()
          }
          return late.state === 'retiring'
        })
      : undefined
  if (result.state === 'retiring') {
    return { retirement: 'retired', liveSessions: 0, reason: null }
  }
  // Surviving daemons must resume terminal admission.
  releaseFence()
  const liveSessions =
    result.state === 'busy' && result.liveSessions !== null
      ? result.liveSessions
      : await withTimeout(countLiveSessions(), timeoutMs, null)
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
