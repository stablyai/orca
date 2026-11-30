import type { OrchestrationDb } from '../../db/orchestration-db'

type RestoredMessageRepointHost = {
  db: OrchestrationDb | null
  schedule: (handle: string) => void
  routeDetachedDirectMessages: (handle: string) => {
    mailboxes: readonly { mailboxHandle: string }[]
    hasMore: boolean
  }
}

/** Schedules pointer repoints for mailboxes with unread or pending mail left across a restart. */
export function scheduleRestoredMessageRepoints(host: RestoredMessageRepointHost): void {
  let handles: Set<string>
  try {
    const db = host.db
    // Pointer-phase rows are excluded from the undelivered scan, so they need their own.
    handles = new Set([
      ...(db?.getUndeliveredUnreadMailboxHandles?.() ?? []),
      ...(db?.getPendingMailboxPointerHandles?.() ?? []),
      // Delivered mail a chat still holds: what became of it is read on this pass.
      ...(db?.getStructuredMailSendMailboxes?.() ?? [])
    ])
  } catch (error) {
    console.warn('[orchestration] failed to scan restored mailboxes', error)
    return
  }
  for (const handle of handles) {
    try {
      if (handle.startsWith('run:') || handle.startsWith('dispatch:')) {
        host.schedule(handle)
        continue
      }
      const routed = host.routeDetachedDirectMessages(handle)
      for (const mailbox of routed.mailboxes) {
        host.schedule(mailbox.mailboxHandle)
      }
      if (!routed.hasMore) {
        host.schedule(handle)
      }
    } catch (error) {
      console.warn(`[orchestration] failed to restore mailbox ${handle}`, error)
      host.schedule(handle)
    }
  }
}
