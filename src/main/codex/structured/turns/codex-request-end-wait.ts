import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { codexStopTarget } from './codex-structured-turn-open-wait'

export const CODEX_STOP_GRACE_MS = 5_000
const waiters = new WeakMap<CodexSession, Set<() => void>>()

function requestInFlight(session: CodexSession): boolean {
  return !session.ended && (session.dispatchPending === true || codexStopTarget(session) !== null)
}

/** Re-reads the provider's turns after each settlement, within the original Stop's budget. */
export function codexStoppedRequestEndWait(
  sessions: ReadonlyMap<string, CodexSession>
): (sessionId: string, stoppedAt: number, graceMs?: number) => Promise<boolean> {
  return async (sessionId, stoppedAt, graceMs = CODEX_STOP_GRACE_MS) => {
    const session = sessions.get(sessionId)
    if (!session || !requestInFlight(session)) {
      return true
    }
    const remaining = stoppedAt + graceMs - Date.now()
    if (remaining <= 0) {
      return false
    }
    let elapsed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<void>((resolve) => {
      timer = setTimeout(
        () => {
          elapsed = true
          resolve()
        },
        remaining
      )
      timer.unref?.()
    })
    try {
      while (!elapsed && requestInFlight(session)) {
        const waiting = waiters.get(session) ?? new Set<() => void>()
        waiters.set(session, waiting)
        const next = Promise.withResolvers<void>()
        waiting.add(next.resolve)
        try {
          await Promise.race([next.promise, budget])
        } finally {
          waiting.delete(next.resolve)
        }
      }
    } finally {
      clearTimeout(timer)
    }
    return !requestInFlight(session)
  }
}

export function settleCodexRequestEndWaiters(session: CodexSession): void {
  const waiting = waiters.get(session)
  waiters.delete(session)
  for (const wake of waiting ?? []) {
    wake()
  }
}
