// Mail restored across a restart goes only to a chat whose agent already runs: recovery starts none.
// A later ordinary delivery to the mailbox (a new message, a check) may start one again, as before.
import { liftStructuredQueueRestartHold } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

const restoredMailboxes = new Set<string>()

export function offerRestoredMailOnlyToRunningAgent(mailboxHandle: string): void {
  restoredMailboxes.add(mailboxHandle)
}

export function offerMailToAnyAgent(mailboxHandle: string): void {
  restoredMailboxes.delete(mailboxHandle)
}

export function restoredMailNeedsRunningAgent(mailboxHandle: string): boolean {
  return restoredMailboxes.has(mailboxHandle)
}

/** Only an open, awake, cleanly idle-evicted chat may resume at boot for restored mail. */
export function canResumeEvictedIdleSession(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
): boolean {
  const rec = host.deps.store.getRecord(sessionId)
  return (
    rec?.lease.claimStatus === 'released' &&
    rec.lease.deathEvidence?.evictedIdle === true &&
    !host.deps.store.isSessionExplicitlyClosed(sessionId) &&
    !host.deps.usageLimitAutoContinue?.isWorkspaceAsleep(
      rec.location.workspaceId,
      rec.location.executionHostId
    )
  )
}

/** Open a cold idle-evicted chat, lift only its restart hold, and wake its waiting mail card. */
export function wakeStructuredMailQueue(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation' | 'wakeQueuedMessages'> | null,
  sessionId: string
): void {
  if (!host || !canResumeEvictedIdleSession(host, sessionId)) {
    host?.wakeQueuedMessages(sessionId)
    return
  }
  void host
    .conversation(sessionId)
    .then(async ({ journal }) => {
      const fence = host.deps.store.getConversation(sessionId)?.currentFence
      if (fence !== undefined) {
        await liftStructuredQueueRestartHold(journal, fence)
      }
      host.wakeQueuedMessages(sessionId)
    })
    .catch(() => {})
}
