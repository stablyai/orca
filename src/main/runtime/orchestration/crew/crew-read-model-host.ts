import type { CrewActivityDeps } from './crew-activity-contract'
import type { CrewRuntimeReaders } from './crew-runtime-watch'
import type { RuntimeCrewReadModelHost } from './runtime-crew-read-model'

/** What the crew read model reads of this runtime, and what wakes it. */
export function crewReadModelHost(deps: CrewActivityDeps): RuntimeCrewReadModelHost {
  const { host, orchestration, events, agents } = deps
  return {
    crewRuntimeReaders: () => crewRuntimeReaders(deps),
    getOrchestrationDb: () => orchestration.openedDb,
    // Read only while no database is bound: a status wake must not stat the disk.
    hasUnboundOrchestrationDbFile: () =>
      !orchestration.openedDb && orchestration.orchestrationDatabase.fileExists(),
    runtimeId: host.runtimeId,
    getStore: () => host.store,
    crewChanges: orchestration.crewChanges,
    crewStatusFreshness: orchestration.crewStatusFreshness,
    orchestrationDbChanges: orchestration.crewDatabaseWatch.changes,
    agentTransitions: agents.agentTransitions,
    // Every list's terminals: a crew shows workers wherever they run.
    onClientEvent: (listener) => events.clientEvents.on(listener, { tabLists: 'every' })
  }
}

function crewRuntimeReaders({
  orchestration,
  records,
  agents,
  mail
}: CrewActivityDeps): CrewRuntimeReaders {
  return {
    getNestedWorkerMaxDepth: () => orchestration.getNestedWorkerMaxDepth(),
    getOrchestrationDispatchAuthority: (handle, context) =>
      orchestration.getOrchestrationDispatchAuthority(handle, context),
    getLiveTerminalPaneKey: (handle, context) => records.getLiveTerminalPaneKey(handle, context),
    getTerminalWorktreeIdForHandle: (handle, context) =>
      records.getTerminalWorktreeIdForHandle(handle, context),
    getTerminalProcessIncarnation: (handle, context) =>
      records.getTerminalProcessIncarnation(handle, context),
    getTerminalHandleForPaneKey: (paneKey, context) =>
      records.getTerminalHandleForPaneKey(paneKey, context),
    getPaneKeyForTerminalHandle: (handle, context) =>
      records.getPaneKeyForTerminalHandle(handle, context),
    getTerminalPaneKey: (handle, context) => records.getTerminalPaneKey(handle, context),
    getOrchestrationFleetAgentStatusSnapshot: (context, rows) =>
      orchestration.getOrchestrationFleetAgentStatusSnapshot(context, rows),
    readAgentStatusOfPanes: (paneKeys) => agents.readAgentStatusOfPanes(paneKeys),
    createTerminalIdentityRawInputs: () => records.createTerminalIdentityRawInputs(),
    createTerminalIdentityReadContext: (inputs) =>
      records.createTerminalIdentityReadContext(inputs),
    orchestrationSenderNames: mail.orchestrationSenderNames
  }
}
