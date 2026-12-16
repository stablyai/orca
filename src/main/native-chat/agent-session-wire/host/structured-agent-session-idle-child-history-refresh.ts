import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import type { RefreshOpenAtRestHistoryContext } from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import { sameProviderChild } from './structured-agent-session-provider-child'

function sourceKey(view: AgentSessionConversationView) {
  return JSON.stringify([
    view.provider,
    activeProviderContext(view).head?.handle,
    view.providerContextBoundary?.operationId,
    view.rewind?.operationId,
    view.rewind?.phase,
    view.accountHome,
    view.launchedAccount,
    view.location,
    view.launchDirectory,
    view.providerSwitchedAtFence
  ])
}

export async function releaseStaleChild(
  context: RefreshOpenAtRestHistoryContext,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionConversationView,
  prove: NonNullable<StructuredAgentSessionAdapter['proveExternalHistoryAdvance']>
): Promise<AgentSessionConversationView | null> {
  const { deps, sessions, runtimeState, retireIdleChild, signal } = context
  const { child, journal, lastProviderTurnCommit: settlement } = session
  const id = record.sessionId
  const adapter = deps.agents?.registration(record.provider)?.adapter
  if (
    !child ||
    !retireIdleChild ||
    !context.tasks ||
    !settlement ||
    !sameProviderChild(settlement, child) ||
    settlement.epoch !== journal.physicalCursor().epoch ||
    child.fence !== record.currentFence
  ) {
    return null
  }

  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const cursor = journal.cursor()
  const physical = journal.physicalCursor()
  const source = sourceKey(record)
  const quiet = () =>
    !signal?.aborted &&
    sessions.get(id) === session &&
    !context.isStarting(id) &&
    !runtimeState?.hasDeliveryWork?.(id) &&
    !runtimeState?.hasPendingIngress?.(id) &&
    !runtimeState?.acquireAborts?.has(id) &&
    !session.switchCommand &&
    !session.restartResume &&
    !structuredAgentSessionHandingOver(journal).size &&
    keptRunningProviderRelayPid(id) === null
  const current = () => {
    if (
      !unchanged() ||
      !quiet() ||
      child.phase !== 'ready' ||
      context.clientDelivery?.childWorkOpen(id) ||
      adapter?.liveTurnId?.(id) ||
      adapter?.holdsDispatch?.(id) ||
      child.heldSends?.()?.size ||
      session.lastProviderTurnCommit !== settlement ||
      (session.lastEndedChild && sameProviderChild(session.lastEndedChild, child))
    ) {
      return false
    }
    const latest = deps.store.getConversation(id)
    const owner = latest?.ownerObservation
    return (
      latest?.currentFence === child.fence &&
      sourceKey(latest) === source &&
      owner?.claimStatus === 'live' &&
      !owner.unreconciled &&
      owner.handoffStage === null &&
      owner.handoffOperationId === null
    )
  }
  if (!current()) {
    return null
  }
  // Only reuse the preflight journal decision. The post-drain check always reads fresh.
  const initialCheck = async (idle: () => boolean, read: () => Promise<boolean>) => {
    const cached = settlement.journalIdle?.()
    if (cached === false || !idle()) {
      return false
    }
    if (cached === true) {
      return true
    }
    const free = await read()
    if (idle()) {
      settlement.journalIdle = () => (unchanged() ? free : undefined)
    }
    return free
  }
  const revalidate = await prove({
    record,
    journal,
    settlement,
    signal,
    logger: deps.logger,
    assertCurrent: () => {
      if (!current()) {
        throw new Error('session-child-active')
      }
    }
  })
  if (
    !revalidate ||
    settlement.dispatchBlocked?.() ||
    !current() ||
    !(await retireIdleChild(context.tasks, id, current, revalidate, initialCheck)) ||
    !quiet()
  ) {
    return null
  }

  const [pending, recoverable] = await Promise.all([
    journal.reads.pendingSubmissions(),
    journal.reads.input({ kind: 'recoverable-submissions' })
  ])
  const fresh = deps.store.getConversation(id)
  if (
    !fresh ||
    !quiet() ||
    session.child ||
    !session.lastEndedChild ||
    !sameProviderChild(session.lastEndedChild, child) ||
    pending.length ||
    recoverable.submissions.some(isQueuedAgentJournalSubmission) ||
    !sameJournalCursor(cursor, journal.cursor()) ||
    !sameJournalCursor(physical, journal.physicalCursor()) ||
    fresh.currentFence <= child.fence ||
    fresh.ownerObservation.deathEvidence?.ownerFence !== child.fence ||
    sourceKey(fresh) !== source
  ) {
    return null
  }
  return fresh
}
