import { useEffect } from 'react'

export type SessionLeaveGuard = (leaving?: 'document') => boolean

let documentLeaveGuard: SessionLeaveGuard | null = null

// Both the sidebar and an item's Back can leave the session underneath without its own Back running.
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
