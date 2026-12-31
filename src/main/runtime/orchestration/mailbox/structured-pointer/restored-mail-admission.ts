// Mail restored across a restart goes only to a chat whose agent already runs: recovery starts none,
// except a cleanly idle-evicted worker or coordinator, or a bot chat the last run did not cut.
// A later ordinary delivery to the mailbox (a new message, a check) may start one again, as before.
import { liftStructuredQueueRestartHold } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import { rewindInDoubt } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { holdMailForStoppedDistro } from '../delivery-hold/stopped-distro-mail-hold'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { holdsOnlyAgentMail } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-lease-release'
import type { AgentSessionJournal } from '../../../../native-chat/agent-session-journal/store/journal-store'

const restoredMailboxes = new Set<string>()
/** The chat recovery itself started for a mailbox, and the runtime fence it started from. */
const restoredStarts = new Map<string, { sessionId: string; fromFence: number }>()

export function offerRestoredMailOnlyToRunningAgent(mailboxHandle: string): void {
  restoredMailboxes.add(mailboxHandle)
}

export function offerMailToAnyAgent(mailboxHandle: string): void {
  restoredMailboxes.delete(mailboxHandle)
  restoredStarts.delete(mailboxHandle)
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

/** The record of a chat no agent holds, that its owner has not closed, in a workspace that is awake
 *  and still exists: a removed workspace's chat can never start again. */
function releasedOpenAwakeRecord(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
) {
  const rec = host.deps.store.getRecord(sessionId)
  return rec?.lease.claimStatus === 'released' &&
    !host.deps.store.isSessionExplicitlyClosed(sessionId) &&
    !host.deps.usageLimitAutoContinue?.isWorkspaceAsleep(
      rec.location.workspaceId,
      rec.location.executionHostId
    ) &&
    !host.deps.isWorkspaceGone?.(rec.location.workspaceId, rec.location.executionHostId)
    ? rec
    : null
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

/** The last agent to exit is the one recovery started, as when that start failed: its bounded retry may. */
function canRetryRestoredStart(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string,
  mailboxHandle: string
): boolean {
  const started = restoredStarts.get(mailboxHandle)
  return (
    started?.sessionId === sessionId &&
    releasedOpenAwakeRecord(host, sessionId)?.lease.deathEvidence?.ownerFence ===
      started.fromFence + 1
  )
}

/** A removed workspace blocks any cold start. Restored mail can wake an idle-evicted worker or
 *  coordinator, or a bot chat that ended as cleanly and the last run did not cut. */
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
    !canResumeEvictedIdleChat(host, sessionId, mailboxHandle) &&
    !canRetryRestoredStart(host, sessionId, mailboxHandle) &&
    !(rec?.lease.deathEvidence?.evictedIdle === true && canWakeRestartHeldBotChat(host, sessionId))
    ? 'restoredMail'
    : null
}

export class StructuredMailNoRunningAgentError extends Error {
  constructor(readonly final: boolean) {
    super()
  }
}

type MailSend = { sessionId: string; mailboxHandle?: string }

function assertMailMayStartAgent(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  { sessionId, mailboxHandle }: MailSend
): void {
  const block = mailStartBlock(host, sessionId, mailboxHandle)
  if (block) {
    throw new StructuredMailNoRunningAgentError(block === 'launchFolderMissing')
  }
}

/** Before the send: settling a rewind in doubt would start the agent ahead of `beginMailStart`. */
export function assertMailMaySettleRewind(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  send: MailSend
): void {
  if (
    rewindInDoubt(host.deps.store.getRecord(send.sessionId)) &&
    !host.reads.agentRunning(send.sessionId)
  ) {
    assertMailMayStartAgent(host, send)
  }
}

/** At admission: throws when no agent answers and this mail may not start one. Call the result once
 *  nothing else refuses the send, so recovery knows which start is its own. */
export function beginMailStart(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  send: MailSend
): () => void {
  const { sessionId, mailboxHandle } = send
  if (host.reads.agentRunning(sessionId) && !host.reads.agentStarting(sessionId)) {
    return () => {}
  }
  assertMailMayStartAgent(host, send)
  return () => {
    const fromFence = host.deps.store.getRecord(sessionId)?.lease.runtimeFence
    if (mailboxHandle && fromFence !== undefined && restoredMailNeedsRunningAgent(mailboxHandle)) {
      restoredStarts.set(mailboxHandle, { sessionId, fromFence })
    }
  }
}

/** Restored mail may go to this chat now: its agent runs, or recovery may start it. */
export function chatTakesRestoredMail(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'> | null,
  sessionId: string,
  mailboxHandle: string
): boolean {
  return (
    host !== null &&
    (host.reads.agentRunning(sessionId) || mailStartBlock(host, sessionId, mailboxHandle) === null)
  )
}

/** The mailbox holds restored mail its chat may not be given now, so no timer retries it either. */
export function restoredMailHeld(
  host: Pick<StructuredMailboxPointerHost, 'takesRestoredMail'> | undefined,
  sessionId: string | null,
  mailboxHandle: string
): boolean {
  return (
    restoredMailNeedsRunningAgent(mailboxHandle) &&
    !(sessionId && host?.takesRestoredMail?.(sessionId, mailboxHandle))
  )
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

/** Its owner did not stop, clear or cut it, nothing is pending or failed but at a usage limit that
 *  ended, and it holds only other agents' mail. */
async function botChatMayLiftRestartHold(
  journal: Pick<AgentSessionJournal, 'queuedMessages' | 'reads'>
): Promise<boolean> {
  return (
    // Any pending send holds it: a person's, the host's own (an idle compaction), or one whose
    // turn may have been cut without the journal saying so.
    (await holdsOnlyAgentMail(
      journal,
      (reason, limitEnded) => reason !== 'restarted' && !limitEnded,
      () => true
    )) &&
    (await journal.reads.orcaStopCut().then(
      (cut) => cut === null,
      () => false
    ))
  )
}

/** Open a cold idle-evicted worker or coordinator chat with restored mail, or a bot chat the restart
 *  held, lift its restart hold, and stay in flight through delivery. Other chats get a plain wake. */
export async function wakeStructuredMailQueue(
  host:
    | (Pick<StructuredAgentSessionHost, 'deps' | 'conversation' | 'serialize'> & {
        queued: Pick<StructuredAgentSessionHost['queued'], 'refresh'>
      })
    | null,
  sessionId: string,
  mailboxHandle?: string
): Promise<void> {
  const evictedIdle =
    host !== null &&
    mailboxHandle !== undefined &&
    restoredMailNeedsRunningAgent(mailboxHandle) &&
    canResumeEvictedIdleChat(host, sessionId, mailboxHandle)
  if (!host || !mailboxHandle || (!evictedIdle && !canWakeRestartHeldBotChat(host, sessionId))) {
    host?.queued.refresh(sessionId)
    return
  }
  // Lifted now, a person's held card could go out too and boot the stopped distro.
  const run = () => void wakeStructuredMailQueue(host, sessionId, mailboxHandle)
  const waiter = { name: `wake:${mailboxHandle}`, run }
  if (await holdMailForStoppedDistro(host.deps, sessionId, waiter)) {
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
        host.queued.refresh(sessionId)
        return
      }
    }
    await host.queued.refresh.andDeliver(sessionId)
  } catch (error) {
    console.warn('[orchestration] waking a restart-held chat queue failed', {
      sessionId,
      mailboxHandle,
      error
    })
  }
}
