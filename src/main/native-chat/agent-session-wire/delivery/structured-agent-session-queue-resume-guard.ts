import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import {
  failureHoldsMail,
  queuePauseLiftOnItsWay
} from '../../agent-session-journal/queued-messages/queued-message-pause'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'
import { usageLimitContinueIdentity } from '../recovery/structured-agent-session-usage-limit-chain'
import type {
  UsageLimitResumeAuthority,
  UsageLimitResumeDecision
} from '../recovery/structured-agent-session-usage-limit-in-force'
import {
  resumeStructuredQueue,
  structuredQueuePauses
} from './structured-agent-session-queued-pause'
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'

type GuardJournal = Pick<AgentSessionJournal, 'queuedMessages' | 'reads'> & {
  reads: Pick<AgentSessionJournal['reads'], 'usageLimitCut' | 'pendingSubmissions'>
}

const cutIdentity = (cut: HostUsageLimitCut | null): string | null =>
  cut && usageLimitContinueIdentity(cut)

const HELD: UsageLimitResumeDecision = { held: true }

/** Whether a Resume must leave the queue held by a usage limit. Runs in the Resume's serialized
 *  mutation (the session writer orders every journal change; account changes are outside it):
 *  held while the limit is in force or its account unsettled; while a send that lifts the
 *  usage-limit pause (a Continue) is on its way, whether or not the cut still reads (a pending send
 *  hides it), so that send delivers first and, refused or withdrawn, leaves the pause; or when the
 *  cut moved during these reads. Not held, the caller checks `stillValid` synchronously after its
 *  last read, immediately before the tombstone; a refused Resume writes nothing. */
export async function structuredQueueResumeHeldByUsageLimit(
  journal: GuardJournal,
  sessionId: string,
  authority: UsageLimitResumeAuthority | undefined
): Promise<UsageLimitResumeDecision> {
  const cut = await journal.reads.usageLimitCut()
  const decision = authority
    ? await authority.decide(sessionId, cut)
    : { held: false as const, stillValid: () => true }
  if (decision.held) {
    return HELD
  }
  const limitPause = (await structuredQueuePauses(journal)).find(failureHoldsMail)
  if (limitPause && queuePauseLiftOnItsWay(limitPause, await journal.reads.pendingSubmissions())) {
    return HELD
  }
  return cutIdentity(await journal.reads.usageLimitCut()) === cutIdentity(cut) ? decision : HELD
}

/** Resume, unless a usage limit holds the queue; the decision's account check runs after the last
 *  read, immediately before the tombstone is admitted. A pre-write check, not a writer fence: provider
 *  ingestion and handover settlement write outside the host's serializer, so a failure admitted
 *  between this check and the tombstone is still lifted by it, as any Resume always did. Fencing the
 *  tombstone inside the writer transaction is a separate follow-up (owner-deferred, item 2922). */
export async function resumeStructuredQueueOutsideUsageLimit(
  ctx: {
    journal: GuardJournal & Parameters<typeof resumeStructuredQueue>[0]
    fence: number
    operationReceipt?: JournalOperationReceipt
  },
  sessionId: string,
  authority: () => UsageLimitResumeAuthority | undefined
): Promise<boolean> {
  const limit = await structuredQueueResumeHeldByUsageLimit(ctx.journal, sessionId, authority())
  return (
    !limit.held &&
    resumeStructuredQueue(ctx.journal, ctx.fence, ctx.operationReceipt, limit.stillValid)
  )
}
