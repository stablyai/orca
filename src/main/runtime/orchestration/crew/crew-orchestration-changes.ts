import { OrchestrationChangeAnnouncements } from '../db/orchestration-change-announcements'
import type { DispatchRowNotice } from '../db/worker-status-notice'
import { getWorkerTerminalAutoReleaseScheduler } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'
import { noteWorkerDispatchWritten } from '../terminal-authority/structured-sessions/structured-worker-custody'
import { retireStrandedWorkerMailMonitor } from '../workers/reports/unread-worker-mail-bounce'
import { createWorkerTaskQueueWake } from './worker-task-queue-wake'
import type { CrewActivityDeps } from './crew-activity-contract'

/** Tells windows, paired devices and bots what changed in the orchestration database. */
export function createCrewOrchestrationChanges(
  deps: CrewActivityDeps
): OrchestrationChangeAnnouncements {
  const { window, host, orchestration, events, agents, bots, workers } = deps
  const wakeQueueHeldByWorkerTask = createWorkerTaskQueueWake(() => orchestration.openedDb)
  return new OrchestrationChangeAnnouncements({
    getDb: () => orchestration.openedDb,
    getStore: () => host.store,
    readLineageByPaneKey: () => bots.agentOrchestrationByPaneKey(),
    workerProgressed: (dispatchId) => bots.announceBotWorkerProgress(dispatchId),
    workerStatusChanged: (dispatchId, change, workerSessionId) => {
      noteWorkerDispatchWritten(orchestration.openedDb, dispatchId)
      getWorkerTerminalAutoReleaseScheduler(host.service).dispatchChanged(dispatchId)
      workers.workerTurnStopReportDeps.usageLimitStall?.retire(dispatchId)
      retireStrandedWorkerMailMonitor(host.key, () => orchestration.openedDb, dispatchId)
      tellBotsOfDispatch(deps, dispatchId, change, workerSessionId)
      wakeQueueHeldByWorkerTask(dispatchId, workerSessionId)
    },
    federatedWorkersChanged: (dispatchIds) => tellBotsOfPairedWorkers(deps, dispatchIds),
    sessionWorkersChanged: (sessionId) => {
      window.notifier?.orchestrationSessionWorkersChanged(sessionId)
      events.emitClientEvent({ type: 'orchestrationSessionWorkersChanged', sessionId })
    },
    repliesChanged: () => agents.agentProjections.orchestrationReply.invalidate(),
    // Paired desktops re-read this host's worker lineage on it, whether a chat or a terminal created the Dispatch.
    lineageChanged: () => events.emitClientEvent({ type: 'agentOrchestrationChanged' }),
    rearmAutoRelease: () => getWorkerTerminalAutoReleaseScheduler(host.service).rearm()
  })
}

function tellBotsOfDispatch(
  { bots }: CrewActivityDeps,
  ...[dispatchId, change, workerSessionId]: Parameters<DispatchRowNotice>
): void {
  const isDeleted = change === 'deleted'
  bots.botChatTreeWorkers.rowChanged(dispatchId, change)
  bots.botItems.workersWritten(dispatchId === null ? [] : [dispatchId], isDeleted)
  if (!isDeleted) {
    bots.botItems.dispatchChanged(dispatchId)
  }
  if (bots.botChatTreeIndex) {
    bots.botChatTreeIndex.dispatchLinkChanged(dispatchId, change, workerSessionId)
  } else {
    bots.botChangeNotices.changed({ kinds: ['workers'] })
  }
}

/** A paired server's worker verdicts changed: their bots re-read (all, if a bot can't be read). */
function tellBotsOfPairedWorkers({ bots }: CrewActivityDeps, dispatchIds: readonly string[]): void {
  bots.botChatTreeWorkers.drop(dispatchIds)
  bots.botItems.workersWritten(dispatchIds)
  const botIds = bots.botChatTreeIndex?.ownersOf(dispatchIds) ?? null
  if (botIds?.length !== 0) {
    bots.botChangeNotices.changed({ ...(botIds ? { botIds } : {}), kinds: ['workers'] })
  }
}
