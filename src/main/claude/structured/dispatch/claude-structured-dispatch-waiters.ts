import type { ClaudeDispatchWaiter } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

export const MAX_RETIRED_DISPATCH_WAITERS = 64
export const MAX_OVERFLOW_DISPATCH_WAITERS = 512

export type ClaudeOverflowDispatchWaiter = {
  clientMessageId: string
  commandLifecycle?: 'queued' | 'started'
}

const overflowWaiters = new WeakMap<ClaudeSession, Map<string, ClaudeOverflowDispatchWaiter>>()

export function overflowDispatchWaiters(
  session: ClaudeSession
): ReadonlyMap<string, ClaudeOverflowDispatchWaiter> | undefined {
  return overflowWaiters.get(session)
}

export function forgetOverflowDispatchWaiter(
  session: ClaudeSession,
  sentUuid: string
): ClaudeOverflowDispatchWaiter | undefined {
  const map = overflowWaiters.get(session)
  const existing = map?.get(sentUuid)
  if (existing) {
    map?.delete(sentUuid)
  }
  return existing
}

export function recordOverflowDispatchWaiter(
  session: ClaudeSession,
  sentUuid: string,
  clientMessageId: string,
  commandLifecycle?: 'queued' | 'started'
): void {
  let map = overflowWaiters.get(session)
  if (!map) {
    map = new Map()
    overflowWaiters.set(session, map)
  }
  const existing = map.get(sentUuid)
  if (existing) {
    if (
      commandLifecycle === 'started' ||
      (commandLifecycle === 'queued' && existing.commandLifecycle !== 'started')
    ) {
      existing.commandLifecycle = commandLifecycle
    }
    return
  }
  if (map.size >= MAX_OVERFLOW_DISPATCH_WAITERS) {
    if (commandLifecycle === undefined) {
      return
    }
    for (const [key, entry] of map) {
      if (entry.commandLifecycle === undefined) {
        map.delete(key)
        break
      }
    }
    if (map.size >= MAX_OVERFLOW_DISPATCH_WAITERS) {
      return
    }
  }
  map.set(sentUuid, {
    clientMessageId,
    ...(commandLifecycle ? { commandLifecycle } : {})
  })
}

export function forgetRetiredWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.retiredDispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.retiredDispatchWaiters.splice(index, 1)
  }
}

/** Queued sends may wait a whole turn; only provider or process evidence settles delivery, never time. */
export function waitForReplay(
  session: ClaudeSession,
  acceptsResult: boolean,
  sentUuid: string,
  replayContentKey: string,
  clientMessageId: string | null,
  requestedAt: number | null
): { waiter: ClaudeDispatchWaiter; promise: Promise<string | null> } {
  let waiter!: ClaudeDispatchWaiter
  const promise = new Promise<string | null>((resolve) => {
    waiter = {
      acceptsResult,
      clientMessageId,
      sentUuid,
      dispatchSequence: session.dispatchSequence,
      requestedAt,
      replayContentKey,
      resolve
    }
    session.dispatchWaiters.push(waiter)
  })
  return { waiter, promise }
}

export function forgetWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  const index = session.dispatchWaiters.indexOf(waiter)
  if (index !== -1) {
    session.dispatchWaiters.splice(index, 1)
  }
}

export function retireWaiter(session: ClaudeSession, waiter: ClaudeDispatchWaiter): void {
  forgetWaiter(session, waiter)
  delete waiter.commandLifecycle
  if (!waiter.retired) {
    waiter.retired = true
    session.retiredDispatchWaiters.push(waiter)
    while (session.retiredDispatchWaiters.length > MAX_RETIRED_DISPATCH_WAITERS) {
      session.replayContentFallbackBlocked = true
      let evictIndex = 0
      for (let i = 0; i < session.retiredDispatchWaiters.length - 1; i++) {
        if (session.retiredDispatchWaiters[i]!.commandLifecycle === undefined) {
          evictIndex = i
          break
        }
      }
      const [evicted] = session.retiredDispatchWaiters.splice(evictIndex, 1)
      if (evicted?.clientMessageId) {
        recordOverflowDispatchWaiter(
          session,
          evicted.sentUuid,
          evicted.clientMessageId,
          evicted.commandLifecycle
        )
      }
    }
  }
}
