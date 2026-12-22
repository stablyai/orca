import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import type { RefreshOpenAtRestHistoryContext } from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionGoneRun } from './structured-agent-session-conversation-open'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'
import { sameProviderChild } from './structured-agent-session-provider-child'
import {
  latestRolloutConfig,
  resolveRolloutFlag,
  rolloutInstallId
} from '../../../updater/rollout/rollout-flags'

/** Memory-only boundary of the latest terminal provider turn commit on an open handle. */
export type StructuredAgentSessionTurnCommit = {
  readonly epoch: string
  readonly turns: readonly { itemId: string; turnId: string; userItemId?: string }[]
  dispatchBlocked?: () => boolean
  journalIdle?: () => boolean | undefined
  readonly committedAt: number
  readonly fence: number
  readonly generation: string | null
}

export type DispatchWorkCheck = (
  record: Pick<AgentSessionRecord, 'sessionId' | 'location' | 'conversationCommand'>,
  settlement?: StructuredAgentSessionTurnCommit
) => boolean

/** Read-only check for whether an idle child's external transcript provably advanced. */
export type StructuredAgentSessionExternalHistoryAdvanceInput = StructuredAgentSessionGoneRun & {
  settlement: StructuredAgentSessionTurnCommit
}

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

// Read per focus so a remote kill switch applies without a restart.
function terminalHistorySyncEnabled(): boolean {
  return (
    hasAppEnvironment() &&
    resolveRolloutFlag('terminal-history-sync', {
      config: latestRolloutConfig(),
      appVersion: getAppEnvironment().getVersion(),
      installId: rolloutInstallId()
    })
  )
}

export async function releaseStaleChild(
  context: RefreshOpenAtRestHistoryContext,
  session: StructuredAgentSessionHostSession,
  record: AgentSessionConversationView,
  prove: NonNullable<StructuredAgentSessionAdapter['proveExternalHistoryAdvance']>
): Promise<AgentSessionConversationView | null> {
  if (!terminalHistorySyncEnabled()) {
    return null
  }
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
  const initialCheck = async (read: () => Promise<boolean>) => {
    const cached = settlement.journalIdle?.()
    if (cached !== undefined) {
      return cached
    }
    const free = await read()
    if (current()) {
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
    settlement.journalIdle?.() === false ||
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
