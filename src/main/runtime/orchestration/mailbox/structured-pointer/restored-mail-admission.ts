// Mail restored across a restart goes only to a chat whose agent already runs: recovery starts none,
// except a cleanly idle-evicted worker or coordinator, or a bot chat the last run did not cut.
// A later ordinary delivery to the mailbox (a new message, a check) may start one again, as before.
import { liftStructuredQueueRestartHold } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { holdsOnlyAgentMail } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-lease-release'
import type { AgentSessionJournal } from '../../../../native-chat/agent-session-journal/journal-store'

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

/** Set once this start knows what the last run cut (bot-chat-restart-wake.ts): whether a session is a
 *  bot's own chat that run did not cut. Until then no bot chat is woken for mail a restart held. */
let botChatOutsideLastRunCut: ((sessionId: string) => boolean) | null = null

export function allowBotChatRestartWake(outsideCut: ((sessionId: string) => boolean) | null): void {
  botChatOutsideLastRunCut = outsideCut
}

/** A chat its owner has not closed, in a workspace that is awake and still exists. */
function openAwakeRecord(host: Pick<StructuredAgentSessionHost, 'deps'>, sessionId: string) {
  const rec = host.deps.store.getRecord(sessionId)
  return rec &&
    !host.deps.store.isSessionExplicitlyClosed(sessionId) &&
    !host.deps.usageLimitAutoContinue?.isWorkspaceAsleep(
      rec.location.workspaceId,
      rec.location.executionHostId
    ) &&
    !host.deps.isWorkspaceGone?.(rec.location.workspaceId, rec.location.executionHostId)
    ? rec
    : null
}

/** The record of a chat no agent holds, that its owner has not closed, in a workspace that is awake
 *  and still exists: a removed workspace's chat can never start again. */
function releasedOpenAwakeRecord(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
) {
  const rec = openAwakeRecord(host, sessionId)
  return rec?.lease.claimStatus === 'released' ? rec : null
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
  return releasedOpenAwakeRecord(host, sessionId)?.lease.deathEvidence?.evictedIdle === true
}

/** A removed workspace blocks any cold start. Restored mail can wake an idle-evicted chat. */
export function mailStartBlock(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string,
  mailboxHandle?: string
): 'launchFolderMissing' | 'restoredMail' | null {
  const rec = host.deps.store.getRecord(sessionId)
  if (rec && host.deps.isWorkspaceGone?.(rec.location.workspaceId, rec.location.executionHostId)) {
    return 'launchFolderMissing'
  }
  return mailboxHandle &&
    restoredMailNeedsRunningAgent(mailboxHandle) &&
    !canResumeEvictedIdleChat(host, sessionId, mailboxHandle)
    ? 'restoredMail'
    : null
}

/** An open, awake bot chat the last run did not cut may be started for the agent mail a restart
 *  held, if its journal agrees (`botChatMayLiftRestartHold`). */
export function canWakeRestartHeldBotChat(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
): boolean {
  return (
    botChatOutsideLastRunCut?.(sessionId) === true &&
    releasedOpenAwakeRecord(host, sessionId) !== null
  )
}

/** Its owner did not stop, clear or cut it, nothing failed or is pending, and it holds only other
 *  agents' mail. */
async function botChatMayLiftRestartHold(
  journal: Pick<AgentSessionJournal, 'queuedMessages' | 'reads'>
): Promise<boolean> {
  return (
    // Any pending send holds it: a person's, the host's own (an idle compaction), or one whose
    // turn may have been cut without the journal saying so.
    (await holdsOnlyAgentMail(
      journal,
      (reason) => reason !== 'restarted',
      () => true
    )) &&
    (await journal.reads.orcaStopCut().then(
      (cut) => cut === null,
      () => false
    ))
  )
}

/** Open a cold idle-evicted worker or coordinator chat with restored mail, or a bot chat the restart
 *  held, lift its restart hold, and stay in flight through delivery. With `attachCold`, a reachable
 *  chat that still has a conversation record is attached so a later mailbox pass can admit parked
 *  mail (host `wakeQueue` sets this; launch redrive does not). Other chats get a plain wake. */
export async function wakeStructuredMailQueue(
  host: Pick<
    StructuredAgentSessionHost,
    'deps' | 'conversation' | 'serialize' | 'wakeQueuedMessages'
  > | null,
  sessionId: string,
  mailboxHandle?: string,
  options?: { attachCold?: boolean }
): Promise<void> {
  const evictedIdle =
    host !== null &&
    mailboxHandle !== undefined &&
    restoredMailNeedsRunningAgent(mailboxHandle) &&
    canResumeEvictedIdleChat(host, sessionId, mailboxHandle)
  if (!host || !mailboxHandle || (!evictedIdle && !canWakeRestartHeldBotChat(host, sessionId))) {
    // After the restart-cut allowlist is installed: attach open/awake chats that still have a
    // conversation record. Before that, launch settlement must stay a plain wake.
    if (
      options?.attachCold &&
      host &&
      mailboxHandle &&
      botChatOutsideLastRunCut !== null &&
      openAwakeRecord(host, sessionId) &&
      host.deps.store.getConversation(sessionId)
    ) {
      try {
        await host.conversation(sessionId)
        // Preserve settlement's queue wake: an already-open chat's conversation() is a no-op.
        host.wakeQueuedMessages(sessionId)
        return
      } catch (error) {
        console.warn('[orchestration] attaching a chat for parked mail failed', {
          sessionId,
          mailboxHandle,
          error
        })
      }
    }
    host?.wakeQueuedMessages(sessionId)
    return
  }
  try {
    // Opened before the lane: an open takes the lane itself, and the lane is not re-entrant.
    const { journal } = await host.conversation(sessionId)
    const lift = async (): Promise<void> => {
      const fence = host.deps.store.getConversation(sessionId)?.currentFence
      if (fence !== undefined) {
        await liftStructuredQueueRestartHold(journal, fence)
      }
    }
    if (evictedIdle) {
      await lift()
    } else {
      const lifted = await host.serialize(sessionId, async () => {
        // Rechecked on the lane: bots, the bot, or the workspace may have changed during the open.
        if (
          !canWakeRestartHeldBotChat(host, sessionId) ||
          !(await botChatMayLiftRestartHold(journal))
        ) {
          return false
        }
        await lift()
        return true
      })
      if (!lifted) {
        host.wakeQueuedMessages(sessionId)
        return
      }
    }
    await host.wakeQueuedMessages.andDeliver(sessionId)
  } catch (error) {
    console.warn('[orchestration] waking a restart-held chat queue failed', {
      sessionId,
      mailboxHandle,
      error
    })
  }
}
