import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import type { OrchestrationWorkerApprovalsFrame } from '../../../../shared/orchestration/orchestration-crew'
import { getPublishedHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { CrewChanges } from './crew-changes'
import { workerDockSourceOfSession } from '../dock/worker-dock-source'
import { readCrewApprovals } from './crew-query'
import { CrewReadModel } from './crew-read-model'
import {
  readCrewRuntimeInputs,
  watchCrewRuntimeSources,
  type CrewRuntimeReaders
} from './crew-runtime-watch'
import { subscribeWorkerApprovals } from './worker-approval-stream'

export type RuntimeCrewReadModelHost = {
  crewRuntimeReaders: () => CrewRuntimeReaders
  getOrchestrationDb: () => OrchestrationDb | null
  hasUnboundOrchestrationDbFile: () => boolean
  runtimeId: string
  getStore: () => RuntimeStore | null
  crewChanges: Pick<CrewChanges, 'subscribeWithIdle'>
  crewStatusFreshness: Pick<CrewChanges, 'subscribe'>
  orchestrationDbChanges: Pick<CrewChanges, 'subscribe'>
  agentTransitions: Pick<AgentTransitionDetector, 'subscribe'>
  onClientEvent: (listener: (event: RuntimeClientEvent) => void) => () => void
}

type CrewReadModelRuntime = { getCrewReadModelHost(): RuntimeCrewReadModelHost }

const crewReadModels = new WeakMap<CrewReadModelRuntime, CrewReadModel>()

function getCrewReadModel(runtime: CrewReadModelRuntime): CrewReadModel {
  let model = crewReadModels.get(runtime)
  if (!model) {
    const host = runtime.getCrewReadModelHost()
    model = new CrewReadModel(
      (previous) =>
        readCrewRuntimeInputs(
          host.crewRuntimeReaders(),
          host.getOrchestrationDb(),
          host.hasUnboundOrchestrationDbFile(),
          getPublishedHostDescriptor(host.runtimeId)?.installationId ?? host.runtimeId,
          previous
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

/** A chat coordinator's worker approvals: its own mailbox and its Runs', read only on their changes. */
export function subscribeOrchestrationWorkerApprovals(
  runtime: CrewReadModelRuntime,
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
              ...db.runs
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
