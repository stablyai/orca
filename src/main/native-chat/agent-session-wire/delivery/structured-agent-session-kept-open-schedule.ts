export const RETRY_FIRST_MS = 2_000
/** Brennan 11-26 (option C): the backoff ceiling, with no cap while an open chat waits. */
export const RETRY_MAX_MS = 5 * 60_000
/** Event-driven providers reconcile via daemon hello/demand after a finite transient-blip backoff. */
export const EVENT_DRIVEN_PROVIDERS: ReadonlySet<string> = new Set(['antigravity'])
export const EVENT_DRIVEN_BACKOFF_MS = [2_000, 5_000, 15_000] as const

/** One daemon start's waiting chats with independent schedules for event-driven vs polling providers. */
export type KeptOpenInstanceRetry = {
  /** Non-event-driven chats on the recurring 5-min ceiling cadence. */
  pollingChats: Set<string>
  /** Active event-driven chats still within their 3 finite backoff attempts. */
  eventChats: Set<string>
  /** Exhausted event-driven chats: never polled by timers; only reconciled on hello or demand. */
  parkedEventChats: Set<string>
  pollDueAt: number | null
  eventDueAt: number | null
  running: boolean
  pollAttempt: number
  eventAttempts: number
  lastStartedAt: number
  woken: boolean
  unwatch: () => void
}

export function createKeptOpenInstanceRetry(): KeptOpenInstanceRetry {
  return {
    pollingChats: new Set<string>(),
    eventChats: new Set<string>(),
    parkedEventChats: new Set<string>(),
    pollDueAt: null,
    eventDueAt: null,
    running: false,
    pollAttempt: 1,
    eventAttempts: 0,
    lastStartedAt: 0,
    woken: false,
    unwatch: () => {}
  }
}

export function nextRetryDueAt(retry: KeptOpenInstanceRetry): number | null {
  if (retry.pollDueAt === null) {
    return retry.eventDueAt
  }
  if (retry.eventDueAt === null) {
    return retry.pollDueAt
  }
  return Math.min(retry.pollDueAt, retry.eventDueAt)
}

export function retryHasAnyChats(retry: KeptOpenInstanceRetry): boolean {
  return retry.pollingChats.size > 0 || retry.eventChats.size > 0 || retry.parkedEventChats.size > 0
}

export function removeChatFromRetry(retry: KeptOpenInstanceRetry, sessionId: string): void {
  retry.pollingChats.delete(sessionId)
  retry.eventChats.delete(sessionId)
  retry.parkedEventChats.delete(sessionId)
  if (retry.pollingChats.size === 0) {
    retry.pollDueAt = null
  }
  if (retry.eventChats.size === 0) {
    retry.eventDueAt = null
  }
}

export function wakeInstanceRetry(retry: KeptOpenInstanceRetry): number | null {
  for (const id of retry.parkedEventChats) {
    retry.eventChats.add(id)
  }
  retry.parkedEventChats.clear()
  retry.eventAttempts = 0
  if (retry.running) {
    retry.woken = true
    return null
  }
  const earliest = retry.lastStartedAt + RETRY_FIRST_MS
  if (retry.eventChats.size > 0) {
    retry.eventDueAt = retry.eventDueAt === null ? earliest : Math.min(retry.eventDueAt, earliest)
  }
  if (retry.pollingChats.size > 0) {
    retry.pollDueAt = retry.pollDueAt === null ? earliest : Math.min(retry.pollDueAt, earliest)
  }
  return nextRetryDueAt(retry)
}

export function rescheduleInstanceRetry(
  retry: KeptOpenInstanceRetry,
  ranPoll: boolean,
  ranEvent: boolean,
  nextCeilingTick: () => number,
  onExhaustedChat: (sessionId: string) => void
): number | null {
  if (retry.woken) {
    retry.woken = false
    const earliest = retry.lastStartedAt + RETRY_FIRST_MS
    if (retry.eventChats.size > 0) {
      retry.eventDueAt = earliest
    }
    if (retry.pollingChats.size > 0) {
      retry.pollDueAt = earliest
    }
    return nextRetryDueAt(retry)
  }
  if (ranPoll && retry.pollingChats.size > 0) {
    retry.pollAttempt += 1
    const backoffMs = RETRY_FIRST_MS * 2 ** (retry.pollAttempt - 1)
    retry.pollDueAt = backoffMs < RETRY_MAX_MS ? Date.now() + backoffMs : nextCeilingTick()
  }
  if (ranEvent && retry.eventChats.size > 0) {
    retry.eventAttempts += 1
    if (retry.eventAttempts < EVENT_DRIVEN_BACKOFF_MS.length) {
      retry.eventDueAt = Date.now() + EVENT_DRIVEN_BACKOFF_MS[retry.eventAttempts]
    } else {
      retry.eventDueAt = null
      for (const id of retry.eventChats) {
        retry.parkedEventChats.add(id)
        onExhaustedChat(id)
      }
      retry.eventChats.clear()
    }
  }
  return nextRetryDueAt(retry)
}
