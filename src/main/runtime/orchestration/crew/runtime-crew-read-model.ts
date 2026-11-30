import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationWorkerApprovalsFrame } from '../../../../shared/orchestration/orchestration-crew'
import { getPublishedHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeWithCrewOperations } from '../../workspaces/persisted-surfaces/crew-operations'
import { workerDockSourceOfSession } from '../dock/worker-dock-source'
import { readCrewApprovals } from './crew-query'
import { CrewReadModel } from './crew-read-model'
import { readCrewRuntimeInputs, watchCrewRuntimeSources } from './crew-runtime-watch'
import { subscribeWorkerApprovals } from './worker-approval-stream'

const crewReadModels = new WeakMap<OrcaRuntimeWithCrewOperations, CrewReadModel>()

function getCrewReadModel(runtime: OrcaRuntimeWithCrewOperations): CrewReadModel {
  let model = crewReadModels.get(runtime)
  if (!model) {
    const host = runtime.getCrewReadModelHost()
    model = new CrewReadModel(
      (previous, deferNames) =>
        readCrewRuntimeInputs(
          host.crewRuntimeReaders(),
          host.getOrchestrationDb(),
          host.hasUnboundOrchestrationDbFile(),
          getPublishedHostDescriptor(host.runtimeId)?.installationId ?? host.runtimeId,
          previous,
          deferNames
        ),
      (wake, relevance, idle) =>
        watchCrewRuntimeSources(
          {
            store: host.getStore(),
            watchChanges: host.crewChanges.subscribeWithIdle,
            watchFreshness: host.crewStatusFreshness.subscribe,
            watchTransitions: (listener) => host.agentTransitions.subscribe(listener),
            watchClient: host.onClientEvent
          },
          wake,
          relevance,
          idle
        )
    )
    crewReadModels.set(runtime, model)
  }
  return model
}

export function getOrchestrationCrewSnapshot(
  runtime: OrcaRuntimeWithCrewOperations,
  party: string
) {
  return getCrewReadModel(runtime).read(party)
}

export function watchOrchestrationCrew(
  runtime: OrcaRuntimeWithCrewOperations,
  party: string
): (wake: () => void) => () => void {
  return (wake) => getCrewReadModel(runtime).subscribe(wake, party)
}

/** A chat coordinator's worker approvals: its own mailbox and its Runs', read only on their changes. */
export function subscribeOrchestrationWorkerApprovals(
  runtime: OrcaRuntimeWithCrewOperations,
  party: string,
  emit: (frame: OrchestrationWorkerApprovalsFrame) => void
): () => void {
  const host = runtime.getCrewReadModelHost()
  const parsed = parseOrcaSessionAddress(party)
  return subscribeWorkerApprovals(
    {
      mailboxes: () => {
        const db = host.getOrchestrationDb()
        // Workers address a cleared chat (a bot's Home Chat) at its /clear root.
        const orcaSessionId = parsed && workerDockSourceOfSession(parsed)
        return db && orcaSessionId && isOrcaSessionId(orcaSessionId)
          ? [
              ...new Set([party, formatOrcaSessionAddress(orcaSessionId)]),
              ...db
                .runsBoundToCoordinator({ orcaSessionId, paneKey: null, terminalHandle: null })
                .map((run) => `run:${run.id}`)
            ]
          : []
      },
      approvals: (mailboxes) => {
        const db = host.getOrchestrationDb()
        return db ? readCrewApprovals(db, mailboxes) : []
      },
      workers: () => getCrewReadModel(runtime).read(party).sections.managing,
      // Terminal identity notices (every agent status or title change) say nothing about approvals.
      watch: host.orchestrationDbChanges.subscribe
    },
    emit
  )
}
