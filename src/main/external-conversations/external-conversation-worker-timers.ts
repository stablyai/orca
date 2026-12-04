import { KeyedDeadlines } from '../../shared/collections/keyed-deadlines'
import type { ConversationEventsDeps } from './external-conversation-events'

export const CONVERSATION_WORKERS_POLL_MS = 10_000
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

type Clock = Pick<ConversationEventsDeps, 'setTimer' | 'now'>

function createTimerQueue(clock: Clock) {
  const items = new KeyedDeadlines()
  let armed: { at: number; cancel: () => void } | undefined
  return {
    set: items.set.bind(items),
    sync(onFire: () => void) {
      const at = items.next
      if (at === armed?.at) {
        return
      }
      armed?.cancel()
      const fire = () => {
        armed = undefined
        onFire()
      }
      armed =
        at === Infinity ? undefined : { at, ...clock.setTimer(fire, Math.max(0, at - clock.now())) }
    },
    takeDue: (now: number) => items.takeDue(now + 1),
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

  setPane(pane: string, deadline?: number, recheckAt?: number): void {
    this.deadlines.set(pane, deadline)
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
