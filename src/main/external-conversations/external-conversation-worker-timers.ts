// Incremental one-shot deadline/staleness timers and scoped remote-fallback poll timer.
import { BrowserGuestPriorityIndex as IndexedMinHeap } from '../../shared/browser/guest-lifecycle/browser-guest-priority-index'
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

const workerDeadlineAt = (since: number, unverifiableSince: number | null): number =>
  Math.min(
    since + CONVERSATION_WORKERS_MAX_RUNNING_MS,
    (unverifiableSince ?? Infinity) + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
  )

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
  const expired = activity !== 'none' && now >= workerDeadlineAt(since, unverifiableSince)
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
  const items = new IndexedMinHeap<void>()
  let armed: { at: number; cancel: () => void } | undefined
  return {
    set(key: string, at: number | null) {
      if (at === null) {
        items.delete(key)
      } else {
        items.set(key, undefined, at)
      }
    },
    sync(onFire: () => void) {
      const at = items.peek()?.key
      if (at === armed?.at) {
        return
      }
      armed?.cancel()
      armed =
        at === undefined
          ? undefined
          : {
              at,
              ...clock.setTimer(
                () => {
                  armed = undefined
                  onFire()
                },
                Math.max(0, at - clock.now())
              )
            }
    },
    takeDue(now: number): string[] {
      const due: string[] = []
      for (let next = items.peek(); next && next.key <= now; next = items.peek()) {
        due.push(next.pageId)
        items.pop()
      }
      return due
    },
    clear() {
      armed?.cancel()
      armed = undefined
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

  setPane(k: string, e: WorkerDeadlineEntry | null): void {
    this.deadlines.set(k, e?.open ? workerDeadlineAt(e.since, e.unverifiableSince) : null)
    this.stalenesses.set(k, e?.open ? (e.watch?.statusExpiresAt ?? null) : null)
  }

  syncDeadlines(onExpired: () => void, onStale: () => void): void {
    this.deadlines.sync(onExpired)
    this.stalenesses.sync(onStale)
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

  clear(): void {
    this.deadlines.clear()
    this.stalenesses.clear()
    this.remotePoll?.cancel()
    this.remotePoll = null
  }
}
