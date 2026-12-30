import { useEffect } from 'react'

type SessionLeaveGuard = (destination?: 'shell') => boolean

let documentLeaveGuard: SessionLeaveGuard | null = null

// The page-drawn host sidebar shares this document with the session it would replace, so it asks here before switching.
export function holdSessionLeave(destination?: 'shell'): boolean {
  return documentLeaveGuard?.(destination) ?? false
}

// Publish the open session's guard while it has a leave to hold; a true return keeps the session.
export function useSessionLeaveGuard(guard: SessionLeaveGuard | null): void {
  useEffect(() => {
    if (guard === null) {
      return
    }
    documentLeaveGuard = guard
    return () => {
      if (documentLeaveGuard === guard) {
        documentLeaveGuard = null
      }
    }
  }, [guard])
}
