import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import {
  currentPlacement,
  currentPlacementKey
} from '../../../provider-relay/provider-relay-placed-records'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { hostUsageLimitContinueTag } from './structured-agent-session-usage-limit-chain'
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
  const { current, retry, warn, observed } = attempt
  return deps.serialize(id, async () => {
    const view = deps.store.getConversation(id)
    if (!view || !current()) {
      return
    }
    if (!isOwnerObservationAtRest(view.ownerObservation)) {
      return 'parked' as const
    }
    const db = deps.openDeps.journalDatabase
    const epoch = await db.sessionEpoch(id)
    const reads = journalSqlReads(db.readers, id)
    const pendingContinue = async () =>
      (await reads.pendingSubmissions()).some(
        (s) =>
          hostUsageLimitContinueTag(s) !== undefined && !s.source && s.handedOverAt === undefined
      )
    const turn =
      epoch && current() && ((await reads.runningTurn({ root: true })) || (await pendingContinue()))
    if (!turn || !current()) {
      return
    }
    const placement = currentPlacement(view)
    const verdict =
      placement?.kind === 'relayed'
        ? await providerRelayRunLiveness(view, { waitMs: 1_500, fresh: true })
        : 'gone'
    if (!current()) {
      return
    }
    if (placement?.kind === 'relayed' && verdict !== 'gone') {
      const { daemon, relayId } = placement
      return { instance: daemon.instance, relayId, kept: verdict === 'kept' }
    }
    const logger = retry ? { ...deps.logger, warn: () => {} } : deps.openDeps.logger
    const openDeps = { ...deps.openDeps, logger }
    const opened = await openStructuredAgentSessionConversationJournal(openDeps, view, {
      skipStaleOnIncomplete: true,
      onJournalOpened: (journal) => observed(journal.observationHandle()),
      assertGoneRunCurrent: () => {
        if (!current()) {
          throw new Error('Unopened root changed during recovery')
        }
      }
    })
    await opened.session.journal.close().catch((error: unknown) => {
      if (current() && (!retry || !opened.incomplete)) {
        warn(error)
      }
    })
    return opened.incomplete ? ('retry' as const) : ('recovered' as const)
  })
}
export function rootOwnerObservation(view: AgentSessionConversationView | null): string {
  return view
    ? JSON.stringify([
        isOwnerObservationAtRest(view.ownerObservation),
        view.ownerObservation.ownerProcess,
        view.currentFence,
        currentPlacementKey(view)
      ])
    : ''
}
