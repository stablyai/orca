// One-shot deadline/staleness timers and scoped remote-fallback poll timer.
import type { ConversationEventsDeps } from './external-conversation-events'

export const CONVERSATION_WORKERS_POLL_MS = 10_000
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

export type WorkerDeadlineEntry = {
  open: boolean
  since: number
  unverifiableSince: number | null
  watch?: { statusExpiresAt?: number | null }
}

export const workerDeadlineExpired = (entry: WorkerDeadlineEntry, now: number): boolean =>
  now - entry.since >= CONVERSATION_WORKERS_MAX_RUNNING_MS ||
  (entry.unverifiableSince !== null &&
    now - entry.unverifiableSince >= CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)

export function computeWorkerWindow(
  activity: 'working' | 'unverifiable' | 'idle' | 'none',
  prior:
    | { open: boolean; timedOut: boolean; since: number; unverifiableSince: number | null }
    | undefined,
  turnEnded: boolean,
  now: number
) {
  const restart = turnEnded || !prior || (!prior.open && !prior.timedOut)
  const since = restart ? now : prior.since
  const unverifiableSince =
    activity === 'unverifiable' ? (restart ? now : (prior?.unverifiableSince ?? now)) : null
  const expired =
    activity !== 'none' && workerDeadlineExpired({ open: true, since, unverifiableSince }, now)
  const open = activity !== 'none' && !expired
  return {
    since,
    unverifiableSince,
    open,
    running: open && activity !== 'idle',
    timedOut: activity === 'none' ? false : expired
  }
}

export class ConversationWorkerTimers {
  private deadline: { at: number; cancel: () => void } | null = null
  private staleness: { at: number; cancel: () => void } | null = null
  private remotePoll: { cancel: () => void } | null = null

  constructor(private readonly clock: Pick<ConversationEventsDeps, 'setTimer' | 'now'>) {}

  sync(
    entries: Iterable<WorkerDeadlineEntry>,
    hasRemotePollPanes: boolean,
    onDeadlineExpired: () => void,
    onStatusStale: () => void,
    onRemotePoll: () => void
  ): void {
    let earliestDeadline: number | null = null
    let earliestStale: number | null = null
    for (const e of entries) {
      if (!e.open) {
        continue
      }
      const overall = e.since + CONVERSATION_WORKERS_MAX_RUNNING_MS
      const due =
        e.unverifiableSince !== null
          ? Math.min(overall, e.unverifiableSince + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
          : overall
      earliestDeadline = earliestDeadline === null ? due : Math.min(earliestDeadline, due)
      const stale = e.watch?.statusExpiresAt
      if (typeof stale === 'number') {
        earliestStale = earliestStale === null ? stale : Math.min(earliestStale, stale)
      }
    }
    this.deadline = this.syncOneShot(this.deadline, earliestDeadline, () => {
      this.deadline = null
      onDeadlineExpired()
    })
    this.staleness = this.syncOneShot(this.staleness, earliestStale, () => {
      this.staleness = null
      onStatusStale()
    })
    if (!hasRemotePollPanes) {
      this.remotePoll?.cancel()
      this.remotePoll = null
    } else if (!this.remotePoll) {
      this.remotePoll = this.clock.setTimer(() => {
        this.remotePoll = null
        onRemotePoll()
      }, CONVERSATION_WORKERS_POLL_MS)
    }
  }

  clear(): void {
    ;[this.deadline, this.staleness, this.remotePoll].forEach((t) => t?.cancel())
    this.deadline = this.staleness = this.remotePoll = null
  }

  private syncOneShot(
    current: { at: number; cancel: () => void } | null,
    earliest: number | null,
    onFire: () => void
  ): { at: number; cancel: () => void } | null {
    if (earliest === null) {
      current?.cancel()
      return null
    }
    if (current?.at === earliest) {
      return current
    }
    current?.cancel()
    return {
      at: earliest,
      cancel: this.clock.setTimer(onFire, Math.max(0, earliest - this.clock.now())).cancel
    }
  }
}
