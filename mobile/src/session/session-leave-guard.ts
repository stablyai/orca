import { useEffect } from 'react'

// `over`: the next page opens over this one, which keeps its state.
type SessionLeaveGuard = (destination?: 'shell' | 'over') => boolean

// A bot's form and a dictation can both have something to lose.
const leaveGuards = new Set<SessionLeaveGuard>()

// The page-drawn host sidebar shares this document with the session it would replace, so it asks here before switching.
export function holdSessionLeave(destination?: 'shell' | 'over'): boolean {
  return [...leaveGuards].some((guard) => guard(destination))
}

// Publish a guard while it has a leave to hold; a true return keeps the session.
export function useSessionLeaveGuard(guard: SessionLeaveGuard | null): void {
  useEffect(() => {
    if (guard === null) {
      return
    }
    leaveGuards.add(guard)
    return () => {
      leaveGuards.delete(guard)
    }
  }, [guard])
}
