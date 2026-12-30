import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import {
  journalSqlReads,
  personSentAfter,
  type JournalSqlReads
} from '../../agent-session-journal/journal-sql-reads'
import { copyJournalCurrentWorkAuthority } from '../../agent-session-journal/status/journal-observer-read'
import { journalSqlWorkAnswerIsCurrent } from '../../agent-session-journal/current-work/journal-sql-work-answer'
import { captureHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { structuredAgentSessionOwnerUnverifiable } from '../observations/structured-agent-session-work-policy'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import { restartOfferDeliveredSince } from '../recovery/structured-agent-session-restart-offer-withdrawal'
import type { StructuredAgentSessionEvictedBy } from './structured-agent-session-stop-cause'
import {
  cutClosingStructuredAgentSession,
  type StructuredAgentSessionConversationLifetimeHost
} from './structured-agent-session-conversation-lifetime-host'

export type StructuredAgentSessionCloseWork = {
  /** A replaced source grants no subject, even to an explicit release that joined the read. */
  sessionId: string | null
  state: 'idle' | 'busy' | 'unknown'
  cursor: AgentJournalCursor | null
}

export type StructuredAgentSessionHostCloseOptions = {
  admit?: (work: StructuredAgentSessionCloseWork) => boolean
  /** With `admit`, an accepted person send after this cut-off keeps the chat open. */
  keepPersonInputAfter?: number
  /** Every production 'evict' names its caller. */
  evictedBy?: StructuredAgentSessionEvictedBy
}

/** Whether closing would lose work to continue; a failure that later accepted work spent stays filed. */
async function restartWorkOpen(
  deps: Pick<StructuredAgentSessionHostDeps, 'recoveryCapsule' | 'now'>,
  sessionId: string,
  reads: JournalSqlReads
): Promise<boolean> {
  const records = await deps.recoveryCapsule?.recordsOf(sessionId, deps.now?.() ?? Date.now())
  if (!records || records.entries.length > 0) {
    return !!records
  }
  for (const { marker } of records.failed) {
    if (!(await restartOfferDeliveredSince(reads, marker))) {
      return true
    }
  }
  return false
}

/** Caller holds host serialization; the resource decision and cut finish before the journal lane releases. */
export async function admitClosingStructuredAgentSession(
  host: StructuredAgentSessionConversationLifetimeHost,
  sessionId: string,
  admit: (work: StructuredAgentSessionCloseWork) => boolean,
  {
    keepPersonInputAfter,
    keepRestartWork
  }: Pick<StructuredAgentSessionHostCloseOptions, 'keepPersonInputAfter'> & {
    /** Refuse an unloaded chat's close that would dismiss its restart offer. */
    keepRestartWork?: boolean
  } = {}
): Promise<void> {
  const session = host.sessions.get(sessionId)
  const child = session?.child
  const { runtimeState, deps } = host.context()
  const current = () => host.sessions.get(sessionId) === session && session?.child === child
  const ownedWork = () =>
    runtimeState.hasDeliveryWork(sessionId) ||
    runtimeState.acquireAborts.has(sessionId) ||
    host.childWorkOpen(sessionId) ||
    (!!child && (child.phase === 'starting' || !!child.close))
  const nothingInFlight = () =>
    current() && !ownedWork() && !runtimeState.hasPendingIngress(sessionId)
  const finish = (state: StructuredAgentSessionCloseWork['state']) =>
    cutClosingStructuredAgentSession(
      host,
      sessionId,
      () =>
        admit({
          sessionId: current() ? sessionId : null,
          state,
          cursor: session?.journal.isClosed === false ? session.journal.cursor() : null
        }) && current()
    )
  if (!session) {
    const stillUnloadedAndIdle = () => {
      const record = deps.store.getConversation(sessionId)
      return (
        nothingInFlight() &&
        record?.ownerObservation.claimStatus === 'released' &&
        !structuredAgentSessionOwnerUnverifiable({ record, child: null })
      )
    }
    let state: StructuredAgentSessionCloseWork['state'] = 'unknown'
    if (stillUnloadedAndIdle()) {
      try {
        const reads = journalSqlReads(deps.journalDatabase.readers, sessionId)
        // Checked inside the close admission: an earlier check can miss a whole person turn that
        // arrived and ended while this close waited for its lane.
        const newer =
          keepPersonInputAfter !== undefined && (await personSentAfter(reads, keepPersonInputAfter))
        const offerOpen = keepRestartWork && (await restartWorkOpen(deps, sessionId, reads))
        if (!offerOpen && stillUnloadedAndIdle()) {
          state = newer ? 'busy' : 'idle'
        }
      } catch (error) {
        deps.logger.warn('reading work before automatic chat close failed', {
          scope: 'automatic-chat-close',
          sessionId,
          error
        })
      }
    }
    finish(state)
    return
  }
  const journal = session.journal
  const capture = () =>
    captureHostStructuredAgentSessionWork(
      { store: deps.store, sessions: host.sessions },
      sessionId,
      journal
    )
  runtimeState.sealEventSink(sessionId)
  const read = async (reads: JournalSqlReads): Promise<void> => {
    let state: StructuredAgentSessionCloseWork['state'] = 'unknown'
    try {
      const authority = copyJournalCurrentWorkAuthority(capture())
      const answer = await reads.work({ authority, operation: { kind: 'child-work' } })
      if (
        current() &&
        answer.result.kind === 'child-work' &&
        journalSqlWorkAnswerIsCurrent(journal, capture, authority, answer)
      ) {
        const work = answer.result
        const busy =
          work.working ||
          work.actionablePrompt ||
          ownedWork() ||
          authority.handingOver.length > 0 ||
          (authority.child?.heldSends?.length ?? 0) > 0
        if (busy) {
          state = 'busy'
        } else if (
          (keepPersonInputAfter !== undefined &&
            (await personSentAfter(reads, keepPersonInputAfter))) ||
          (await reads.input({ kind: 'recoverable-submissions' })).submissions.some(
            isQueuedAgentJournalSubmission
          )
        ) {
          state = 'busy'
        } else if (
          nothingInFlight() &&
          authority.record &&
          authority.record.ownerObservation.claimStatus !== 'conflicted' &&
          !structuredAgentSessionOwnerUnverifiable({
            record: authority.record,
            child: child && { fence: child.fence }
          }) &&
          (!(authority.replaced && authority.record.currentFence <= authority.replaced.fence) ||
            // A released claim left no owner for the replaced run's fence to stand for, but a chat
            // waiting to be continued after a restart looks the same: only its restart record tells.
            (!child &&
              !authority.replaced.kept &&
              authority.record.ownerObservation.claimStatus === 'released' &&
              !(await deps.recoveryCapsule?.holds(sessionId)) &&
              nothingInFlight() &&
              journalSqlWorkAnswerIsCurrent(journal, capture, authority, answer))) &&
          !(child && session.lastEndedChild && sameProviderChild(child, session.lastEndedChild))
        ) {
          state = 'idle'
        }
      }
    } catch (error) {
      deps.logger.warn('reading work before automatic chat close failed', {
        scope: 'automatic-chat-close',
        sessionId,
        error
      })
    }
    finish(state)
  }
  let ordered: Promise<void> | undefined
  try {
    if (!journal.isClosed) {
      ordered = journal.readInOrder(read)
    }
  } catch (error) {
    deps.logger.warn('joining automatic chat close admission failed', {
      scope: 'automatic-chat-close',
      sessionId,
      error
    })
  }
  if (ordered) {
    await ordered
  } else {
    finish('unknown')
  }
}
