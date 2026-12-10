// Mail restored across a restart goes only to a chat whose agent already runs: recovery starts none.
// A later ordinary delivery to the mailbox (a new message, a check) may start one again, as before.
import {
  orchestrationMailNotice,
  USER_MESSAGE_SOURCE
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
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

/** Only an open, awake, cleanly idle-evicted worker (`dispatch:`) or coordinator (`run:`) chat may resume at launch. */
export function canResumeEvictedIdleChat(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string,
  mailboxHandle: string | undefined
): boolean {
  if (!mailboxHandle?.startsWith('dispatch:') && !mailboxHandle?.startsWith('run:')) {
    return false
  }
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

async function canWakeEvictedIdleChatJournal(
  journal: Awaited<ReturnType<StructuredAgentSessionHost['conversation']>>['journal']
): Promise<boolean> {
  const [pauses, cards, pending] = await Promise.all([
    journal.queuedMessages.pauses(),
    journal.queuedMessages.list(),
    journal.reads.pendingSubmissions()
  ])
  return (
    !pauses.some((pause) => pause.reason === 'failed' || pause.reason === 'stopped') &&
    !cards.some((card) => !orchestrationMailNotice(card.body.from)) &&
    !pending.some(
      (submission) =>
        submission.source?.kind === USER_MESSAGE_SOURCE.kind ||
        (submission.source === undefined && submission.origin === 'client')
    )
  )
}

/** Restored-mail admission may resume an idle-evicted chat only when its journal holds no failure/stop pause or person work. */
export async function journalAllowsEvictedIdleMailResume(
  host: Pick<StructuredAgentSessionHost, 'conversation'>,
  sessionId: string
): Promise<boolean> {
  try {
    const { journal } = await host.conversation(sessionId)
    return await canWakeEvictedIdleChatJournal(journal)
  } catch {
    return false
  }
}

/** Synchronous restored-mail admission check for `beforeRun` right before execution. */
export function canAdmitRestoredMailSendSync(
  host: Pick<StructuredAgentSessionHost, 'agentRunning' | 'reads' | 'deps'>,
  sessionId: string,
  mailboxHandle: string | undefined
): boolean {
  if (!mailboxHandle || !restoredMailNeedsRunningAgent(mailboxHandle)) {
    return true
  }
  return (
    (host.agentRunning(sessionId) && !host.reads.agentStarting(sessionId)) ||
    canResumeEvictedIdleChat(host, sessionId, mailboxHandle)
  )
}

/** Restored-mail send admission: running agents pass; cold idle-evicted chats also require a mail-only journal. */
export async function canAdmitRestoredMailSend(
  host: Pick<StructuredAgentSessionHost, 'agentRunning' | 'reads' | 'deps' | 'conversation'>,
  sessionId: string,
  mailboxHandle: string | undefined
): Promise<boolean> {
  if (!mailboxHandle || !restoredMailNeedsRunningAgent(mailboxHandle)) {
    return true
  }
  if (host.agentRunning(sessionId) && !host.reads.agentStarting(sessionId)) {
    return true
  }
  return (
    canResumeEvictedIdleChat(host, sessionId, mailboxHandle) &&
    (await journalAllowsEvictedIdleMailResume(host, sessionId))
  )
}

/** At launch only, open a cold idle-evicted worker or coordinator chat, lift its restart hold, and stay in flight through delivery. */
export async function wakeStructuredMailQueue(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation' | 'wakeQueuedMessages'> | null,
  sessionId: string,
  mailboxHandle?: string
): Promise<void> {
  if (
    !host ||
    !mailboxHandle ||
    !restoredMailNeedsRunningAgent(mailboxHandle) ||
    !canResumeEvictedIdleChat(host, sessionId, mailboxHandle)
  ) {
    host?.wakeQueuedMessages(sessionId)
    return
  }
  try {
    const { journal } = await host.conversation(sessionId)
    if (!(await canWakeEvictedIdleChatJournal(journal))) {
      host.wakeQueuedMessages(sessionId)
      return
    }
    const fence = host.deps.store.getConversation(sessionId)?.currentFence
    if (fence !== undefined) {
      await liftStructuredQueueRestartHold(journal, fence)
    }
    await host.wakeQueuedMessages.andDeliver(sessionId)
  } catch (error) {
    console.warn('[orchestration] waking idle-evicted chat queue failed', {
      sessionId,
      mailboxHandle,
      error
    })
  }
}
