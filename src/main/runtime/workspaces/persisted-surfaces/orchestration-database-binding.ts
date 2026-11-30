import { orchestrationDbFile } from '../../orchestration/db/orchestration-db-file'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { OrcaRuntimeWithPtyForegroundProcessReads } from '../../client/runtime-client-state'
import { getWorkerTerminalAutoReleaseScheduler } from '../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { AgentActivityOrchestrationResult } from '../../../../shared/rpc-contract/agent-activity/agent-activity-params'
import { createAgentOrchestrationChangeNotice } from './agent-orchestration-change-notice'
import { AgentOrchestrationSnapshotRevision } from './agent-orchestration-snapshot-revision'

// Keyed by runtime, not a field: the database can open while the runtime is still constructing.
const runtimesWatchingAutoReleaseSetting = new WeakSet<object>()
const workerChangeUnsubscribeByRuntime = new WeakMap<object, () => void>()

export abstract class OrcaRuntimeWithOrchestrationDatabaseBinding extends OrcaRuntimeWithPtyForegroundProcessReads {
  protected orchestrationDbPath(): string {
    return orchestrationDbFile(getAppEnvironment().getPath('userData'))
  }

  /** A paired computer handed back replies to asks: the asking chats' cards read them again. */
  notifyPeerMailReturned(): void {
    this.notifier?.peerMailReturned?.()
    this.emitClientEvent({ type: 'peerMailReturned' })
  }

  private readonly agentOrchestrationSnapshot = new AgentOrchestrationSnapshotRevision(() =>
    this.agentOrchestrationByPaneKey()
  )

  // Paired desktops re-read this host's worker lineage on it, whether a chat or a terminal created the Dispatch.
  private readonly noteAgentOrchestrationChanged = createAgentOrchestrationChangeNotice(() =>
    this.emitClientEvent({ type: 'agentOrchestrationChanged' })
  )

  readAgentOrchestrationSince(sinceRevision?: number): AgentActivityOrchestrationResult {
    this._orchestrationDb?.flushChangeEvents()
    return this.agentOrchestrationSnapshot.since(sinceRevision)
  }

  protected bindWorkerTerminalAutoRelease(db: OrchestrationDb): void {
    workerChangeUnsubscribeByRuntime.get(this)?.()
    workerChangeUnsubscribeByRuntime.set(
      this,
      db.onChangeEvents((events) => {
        if (this._orchestrationDb !== db) {
          return
        }
        let workerStatusChanged = false
        let autoReleaseChanged = false
        const changedSessions = new Set<string>()
        for (const event of events) {
          if (event.kind === 'workerStatus') {
            workerStatusChanged = true
            // A worker can settle with no agent phase change (a failed start, a release); bots re-read.
            this.workerTurnStopReportDeps.usageLimitStall?.retire(event.dispatchId)
            this.botDispatchChanged(event.dispatchId, event.change)
          } else if (event.kind === 'workerTerminalAutoRelease') {
            autoReleaseChanged = true
          } else if (event.kind === 'sessionWorkers') {
            for (const sessionId of event.sessionIds) {
              changedSessions.add(sessionId)
            }
          } else if (event.kind === 'federatedWorkers') {
            // A paired server's changed verdict writes no row, so its readers are told here.
            this.botFederatedWorkersChanged(event.dispatchIds)
          }
        }
        if (workerStatusChanged) {
          this.agentOrchestrationSnapshot.invalidate()
          this.noteAgentOrchestrationChanged()
        }
        if (autoReleaseChanged) {
          getWorkerTerminalAutoReleaseScheduler(this).rearm()
        }
        for (const sessionId of changedSessions) {
          this.notifier?.orchestrationSessionWorkersChanged?.(sessionId)
          this.emitClientEvent({ type: 'orchestrationSessionWorkersChanged', sessionId })
        }
      })
    )
    db.workerAutoReleaseEnabled = () =>
      this.store?.getSettings?.()?.orchestrationWorkerAutoReleaseEnabled !== false
    if (this.store?.onSettingsChanged && !runtimesWatchingAutoReleaseSetting.has(this)) {
      runtimesWatchingAutoReleaseSetting.add(this)
      // Turning the setting off drops the timer; turning it on finds the deadlines still due.
      this.store.onSettingsChanged((updates) => {
        if ('orchestrationWorkerAutoReleaseEnabled' in updates && this._orchestrationDb) {
          getWorkerTerminalAutoReleaseScheduler(this).rearm()
        }
      })
    }
  }
}
