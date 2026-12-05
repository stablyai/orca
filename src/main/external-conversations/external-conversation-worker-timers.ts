import { KeyedDeadlines } from '../../shared/collections/keyed-deadlines'
import type { ConversationEventsDeps } from './external-conversation-events'

export const CONVERSATION_WORKERS_POLL_MS = 10_000
export const CONVERSATION_WORKERS_MAX_RUNNING_MS = 6 * 60 * 60 * 1000
export const CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS = 15 * 60 * 1000

type Clock = Pick<ConversationEventsDeps, 'setTimer' | 'now'>

export function createWorkerTimerQueue(clock: Clock, onFire: () => void) {
  const items = new KeyedDeadlines()
  let armed: { at: number; cancel: () => void } | undefined
  return {
    set: items.set.bind(items),
    sync() {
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
