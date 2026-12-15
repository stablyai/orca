import type { OrchestrationDb } from '../../db/orchestration-db'

export function repointRestoredMailboxes(
  db: OrchestrationDb | null,
  schedule: (handle: string) => void,
  routeDetached: (handle: string) => {
    mailboxes: readonly { mailboxHandle: string }[]
    hasMore: boolean
  }
): void {
  let handles: Set<string>
  try {
    handles = restoredMailboxHandles(db)
  } catch (error) {
    console.warn('[orchestration] failed to scan restored mailboxes', error)
    return
  }
  for (const handle of handles) {
    try {
      if (handle.startsWith('run:') || handle.startsWith('dispatch:')) {
        schedule(handle)
        continue
      }
      const routed = routeDetached(handle)
      for (const mailbox of routed.mailboxes) {
        schedule(mailbox.mailboxHandle)
      }
      if (!routed.hasMore) {
        schedule(handle)
      }
    } catch (error) {
      console.warn(`[orchestration] failed to restore mailbox ${handle}`, error)
      schedule(handle)
    }
  }
}

function restoredMailboxHandles(db: OrchestrationDb | null): Set<string> {
  return new Set([
    ...(db?.getUndeliveredUnreadMailboxHandles?.() ?? []),
    ...(db?.getPendingMailboxPointerHandles?.() ?? []),
    ...(db?.getStructuredMailSendMailboxes?.() ?? [])
  ])
}
