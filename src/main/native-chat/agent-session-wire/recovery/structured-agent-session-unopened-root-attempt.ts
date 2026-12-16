import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { isOwnerObservationAtRest } from '../host/structured-agent-session-at-rest-history-refresh'
import { openStructuredAgentSessionConversationJournal } from '../host/structured-agent-session-conversation-open'
import type { UnopenedRootRecoveryDeps } from './structured-agent-session-unopened-root-recovery'

export function recoverUnopenedRoot(
  deps: UnopenedRootRecoveryDeps,
  id: string,
  attempt: {
    current: () => boolean
    observed: (token: string) => void
    warn: (error: unknown) => void
    retry: boolean
  }
) {
  const { current } = attempt
  return deps.serialize(id, async () => {
    const view = deps.store.getConversation(id)
    if (!view || !current()) {
      return
    }
    if (!isOwnerObservationAtRest(view.ownerObservation)) {
      return 'parked' as const
    }
    const placement = currentPlacement(view)
    if (placement?.kind === 'relayed') {
      const verdict = await providerRelayRunLiveness(view, { waitMs: 1_500, fresh: true })
      if (!current()) {
        return
      }
      if (verdict !== 'gone') {
        return { placement, kept: verdict === 'kept' }
      }
    }
    const db = deps.openDeps.journalDatabase
    const epoch = await db.sessionEpoch(id)
    if (!epoch || !current()) {
      return
    }
    const turn = await journalSqlReads(db.readers, id).runningTurn({ root: true })
    if (!turn || !current()) {
      return
    }
    const openDeps = attempt.retry
      ? { ...deps.openDeps, logger: { ...deps.logger, warn: () => {} } }
      : deps.openDeps
    const opened = await openStructuredAgentSessionConversationJournal(openDeps, view, {
      skipStaleOnIncomplete: true,
      onJournalOpened: (journal) => attempt.observed(journal.observationHandle()),
      assertGoneRunCurrent: () => {
        if (!current()) {
          throw new Error('Unopened root changed during recovery')
        }
      }
    })
    await opened.session.journal.close().catch((error: unknown) => {
      if (current() && (!attempt.retry || !opened.incomplete)) {
        attempt.warn(error)
      }
    })
    return opened.incomplete ? ('retry' as const) : ('recovered' as const)
  })
}
export function rootOwnerObservation(view: AgentSessionConversationView | null): string {
  if (!view) {
    return ''
  }
  const { ownerObservation: owner } = view
  return JSON.stringify([
    isOwnerObservationAtRest(owner),
    owner.ownerProcess,
    view.currentFence,
    currentPlacement(view)
  ])
}
