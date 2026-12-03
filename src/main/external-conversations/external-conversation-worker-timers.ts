// Incremental one-shot deadline/staleness timers and scoped remote-fallback poll timer.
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

export const workerDeadlineExpired = (e: WorkerDeadlineEntry, now: number): boolean =>
  now - e.since >= CONVERSATION_WORKERS_MAX_RUNNING_MS ||
  (e.unverifiableSince !== null &&
    now - e.unverifiableSince >= CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)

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
    timedOut: activity !== 'none' && expired
  }
}

type Clock = Pick<ConversationEventsDeps, 'setTimer' | 'now'>

function createTimerQueue(clock: Clock) {
  const items = new Map<string, number>()
  let armed: { at: number; key: string; cancel: () => void } | null = null
  const arm = (key: string, at: number, onFire: () => void) => {
    const cancel = clock.setTimer(
      () => {
        armed = null
        onFire()
      },
      Math.max(0, at - clock.now())
    ).cancel
    armed = { at, key, cancel }
  }
  const rearm = (onFire: () => void) => {
    if (armed) {
      return
    }
    let best: [string, number] | null = null
    for (const p of items) {
      if (!best || p[1] < best[1]) {
        best = p
      }
    }
    if (best) {
      arm(best[0], best[1], onFire)
    }
  }
  return {
    set(key: string, at: number | null, onFire: () => void) {
      if (at === null) {
        items.delete(key)
      } else {
        items.set(key, at)
      }
      if (at !== null && (!armed || at < armed.at)) {
        armed?.cancel()
        arm(key, at, onFire)
      } else if (armed?.key === key && (at === null || at > armed.at)) {
        armed.cancel()
        armed = null
        rearm(onFire)
      }
    },
    rearm,
    due(now: number, consume: boolean): string[] {
      const out: string[] = []
      for (const [k, at] of items) {
        if (at <= now) {
          if (consume) {
            items.delete(k)
          }
          out.push(k)
        }
      }
      return out
    },
    clear() {
      armed?.cancel()
      armed = null
      items.clear()
    }
  }
}

export class ConversationWorkerTimers {
  readonly deadlines: ReturnType<typeof createTimerQueue>
  readonly stalenesses: ReturnType<typeof createTimerQueue>
  private remotePoll: { cancel: () => void } | null = null
  constructor(private readonly clock: Clock) {
    this.deadlines = createTimerQueue(clock)
    this.stalenesses = createTimerQueue(clock)
  }

  setPane(k: string, e: WorkerDeadlineEntry | null, onExp: () => void, onStale: () => void): void {
    const due = e?.open
      ? Math.min(
          e.since + CONVERSATION_WORKERS_MAX_RUNNING_MS,
          e.unverifiableSince !== null
            ? e.unverifiableSince + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
            : Infinity
        )
      : null
    this.deadlines.set(k, due, onExp)
    this.stalenesses.set(k, e?.open ? (e.watch?.statusExpiresAt ?? null) : null, onStale)
  }

  syncRemotePoll(hasRemote: boolean, onPoll: () => void): void {
    if (!hasRemote) {
      this.remotePoll?.cancel()
      this.remotePoll = null
    } else if (!this.remotePoll) {
      this.remotePoll = this.clock.setTimer(() => {
        this.remotePoll = null
        onPoll()
      }, CONVERSATION_WORKERS_POLL_MS)
    }
  }

  dueDeadlines = (now: number, get: (k: string) => WorkerDeadlineEntry | undefined) =>
    this.deadlines.due(now, false).filter((k) => {
      const e = get(k)
      return Boolean(e?.open && workerDeadlineExpired(e, now))
    })

  clear(): void {
    this.deadlines.clear()
    this.stalenesses.clear()
    this.remotePoll?.cancel()
    this.remotePoll = null
  }
}
