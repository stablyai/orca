import { useEffect } from 'react'

export type SessionLeaveGuard = (leaving?: 'document') => boolean

let documentLeaveGuard: SessionLeaveGuard | null = null

// With an item over the session, the router can go back even when leaving both exits the document.
export const holdSessionLeave: SessionLeaveGuard = (leaving) =>
  documentLeaveGuard?.(leaving) ?? false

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
