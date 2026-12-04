import { BrowserGuestPriorityIndex as IndexedMinHeap } from '../../shared/browser/guest-lifecycle/browser-guest-priority-index'
import type { ConversationEventsDeps } from './external-conversation-events'

export const CONVERSATION_WORKERS_POLL_MS = 10_000
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

type WorkerDeadlineEntry = {
  open: boolean
  since: number
  unverifiableSince: number | null
}

const workerDeadlineAt = (since: number, unverifiableSince: number | null): number =>
  Math.min(
    since + CONVERSATION_WORKERS_MAX_RUNNING_MS,
    (unverifiableSince ?? Infinity) + CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
  )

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
  constructor(clock: Clock) {
    this.deadlines = createTimerQueue(clock)
    this.stalenesses = createTimerQueue(clock)
  }

  setPane(pane: string, entry: WorkerDeadlineEntry | null, recheckAt: number | null = null): void {
    this.deadlines.set(
      pane,
      entry?.open ? workerDeadlineAt(entry.since, entry.unverifiableSince) : null
    )
    this.stalenesses.set(pane, recheckAt)
  }

  syncDeadlines(onExpired: () => void, onStale: () => void): void {
    this.deadlines.sync(onExpired)
    this.stalenesses.sync(onStale)
  }

  clear(): void {
    this.deadlines.clear()
    this.stalenesses.clear()
  }
}
