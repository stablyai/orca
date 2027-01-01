import { emptyCrew, type OrchestrationCrewSnapshot } from '#shared/orchestration/orchestration-crew'
import { crewRecipientAvailability } from './crew-recipient-availability'
import { createCrewRowReader } from './crew-row'
import { crewParentRelations } from './crew-parent-relations'
import { createCrewHostDerivation } from './crew-host-derivation'
import {
  addCoordinatorParties,
  addWorkerParties,
  findAskingParty,
  partiesWithQuestions,
  peerAddressRule,
  trafficWithOthers
} from './crew-snapshot-parties'
import { CrewSnapshotRows } from './crew-snapshot-rows'
import type { CrewReadDependencies } from './crew-read-dependencies'
import type { CrewRelevance } from './crew-changes'

export function buildCrewSnapshot(
  address: string,
  deps: CrewReadDependencies,
  host = createCrewHostDerivation(deps),
  /** Collects the panes, chats and dispatches the rows read, so unrelated wakes can be skipped. */
  relevance?: CrewRelevance
): OrchestrationCrewSnapshot {
  deps = { ...host.deps, now: deps.now }
  const db = deps.db
  if (!db) {
    return emptyCrew(deps.retainedDbExists ? 'unknown' : 'ok')
  }
  const now = deps.now ?? Date.now()
  const identity = deps.openIdentityRead?.()
  if (identity) {
    deps = { ...deps, ...identity }
  }
  const registry = host.registry.fork(identity)
  const readRow = createCrewRowReader({ db, deps, host, now, relevance })
  const self = findAskingParty(address, host, registry, deps)
  if (!self) {
    return emptyCrew('unknown')
  }
  const { sourceInputs } = host
  const remoteAttachment = self.paneKey
    ? sourceInputs.activeRemoteAttachmentForPane(self.paneKey)
    : undefined
  const canAddressPeer = peerAddressRule(self, remoteAttachment, deps)
  addCoordinatorParties(host, registry, sourceInputs.ownedRuns(self))
  // Read anew each time: every party found can add an address.
  const selfAliases = () => registry.aliasesFor(self.address)
  relevance?.addSelf(self, selfAliases(), remoteAttachment?.id)
  const traffic = sourceInputs.traffic(selfAliases(), now)
  const questions = sourceInputs.questions(selfAliases())
  addWorkerParties(host, registry, [
    ...new Set([
      ...traffic.map((message) => message.peer),
      ...questions.map((question) => `dispatch:${question.dispatch_id}`)
    ])
  ])
  const waiting = partiesWithQuestions(questions, self, registry)
  addCoordinatorParties(
    host,
    registry,
    traffic.map((message) => message.peer)
  )

  const rows = new CrewSnapshotRows(readRow)
  const approvals = Map.groupBy(
    sourceInputs.approvals(selfAliases()),
    ({ approval }) => approval.worker.dispatchId
  )
  rows.addWorkers(self, host.relations.get(self.address) ?? [], approvals)
  const parents = sourceInputs.parentInputs(selfAliases(), self.paneKey ? [self.paneKey] : [])
  rows.addManagers(crewParentRelations(parents, self, registry, deps))
  rows.addConversations(trafficWithOthers(traffic, self, registry))
  rows.addPendingQuestions(waiting)
  rows.setSendAddresses(
    crewRecipientAvailability(
      host,
      self,
      rows.sendCandidates(),
      deps,
      canAddressPeer,
      Boolean(remoteAttachment)
    )
  )
  return rows.snapshot
}
