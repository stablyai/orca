import { useEffect } from 'react'

type SessionLeaveGuard = (destination?: 'shell') => boolean

// A bot's form and a dictation can both have something to lose.
const leaveGuards = new Set<SessionLeaveGuard>()

// The page-drawn host sidebar shares this document with the session it would replace, so it asks here before switching.
export function holdSessionLeave(destination?: 'shell'): boolean {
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
