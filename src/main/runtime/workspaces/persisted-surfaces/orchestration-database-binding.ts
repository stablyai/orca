import type { ExternalConversationSeam } from '../../../external-conversations/external-conversation-seam'
import { deletedCoordinatorChat } from '../../rpc/methods/orchestration/messaging/deleted-coordinator-chat'
import { currentRunCoordinatorOrcaSessionId } from '../../orchestration/db/runs/run-coordinator-orca-session'
import { orchestrationDbFile } from '../../orchestration/db/orchestration-db-file'
import { whenOrchestrationDbClassLoads } from '../../orchestration/db/orchestration-db-class'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { OrcaRuntimeWithPtyForegroundProcessReads } from '../../client/runtime-client-state'
import { getWorkerTerminalAutoReleaseScheduler } from '../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { AgentActivityOrchestrationResult } from '../../../../shared/rpc-contract/agent-activity/agent-activity-params'
import { createAgentOrchestrationChangeNotice } from './agent-orchestration-change-notice'
import { AgentOrchestrationSnapshotRevision } from './agent-orchestration-snapshot-revision'
import { retireStrandedWorkerMailMonitor } from '../../orchestration/workers/reports/unread-worker-mail-bounce'

// Keyed by runtime, not a field: the database can open while the runtime is still constructing.
const runtimesWatchingAutoReleaseSetting = new WeakSet<object>()

export abstract class OrcaRuntimeWithOrchestrationDatabaseBinding extends OrcaRuntimeWithPtyForegroundProcessReads {
  abstract getExternalConversationSeam(): ExternalConversationSeam | null

  protected orchestrationDbPath(): string {
    return orchestrationDbFile(getAppEnvironment().getPath('userData'))
  }

  /** For sync hooks that may create the database: writes now, or once its code has loaded. */
  withOrchestrationDb(write: (db: OrchestrationDb) => void): void {
    whenOrchestrationDbClassLoads(() => write(this.getOrchestrationDb()))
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
    return this.agentOrchestrationSnapshot.since(sinceRevision)
  }

  protected bindOrchestrationSchedulers(db: OrchestrationDb): void {
    db.reports.start(
      this.store?.getSettings?.()?.orchestrationCoordinatorReportIntervalMinutes,
      (mailbox) => {
        if (this._orchestrationDb === db) {
          this.notifyMessageArrived(mailbox, 'status')
        }
      },
      (runId) => {
        const run = db.getRun(runId)
        if (!run || deletedCoordinatorChat(run)) {
          return 'closed'
        }
        const id = currentRunCoordinatorOrcaSessionId(run)
        if (!id && !run.coordinator_handle) {
          return 'closed'
        }
        return id && this.getExternalConversationSeam()?.linkForSession(id) ? 'linked' : 'open'
      }
    )
    // A worker can settle with no agent phase change (a failed start, a release); bots re-read.
    db.workerStatusListener = (dispatchId, change) => {
      if (change === 'progress' && dispatchId !== null) {
        // Progress notes only touch active dispatches (never cached in the settled worker cache)
        // and never alter lineage or usage-limit facts.
        const owners = this.botChatTreeIndex?.knownDispatchOwners(dispatchId)
        if (owners?.size !== 0) {
          this.botChangeNotices.changed({
            ...(owners ? { botIds: [...owners] } : {}),
            kinds: ['workers']
          })
        }
        return
      }
      this.workerTurnStopReportDeps.usageLimitStall?.retire(dispatchId)
      retireStrandedWorkerMailMonitor(this, () => this._orchestrationDb, dispatchId)
      this.botDispatchChanged(dispatchId, change)
      this.agentOrchestrationSnapshot.invalidate()
      this.agentProjections.orchestrationReply.invalidate()
      this.noteAgentOrchestrationChanged()
    }
    db.workerTerminalAutoReleaseListener = () => {
      if (this._orchestrationDb === db) {
        getWorkerTerminalAutoReleaseScheduler(this).rearm()
      }
    }
    db.sessionWorkersListener = (sessionId) => {
      this.notifier?.orchestrationSessionWorkersChanged?.(sessionId)
      this.emitClientEvent({ type: 'orchestrationSessionWorkersChanged', sessionId })
    }
    // A paired server's changed verdict writes no row, so its readers are told here.
    db.federatedWorkersListener = (dispatchIds) => {
      this.botFederatedWorkersChanged(dispatchIds)
      this.agentProjections.orchestrationReply.invalidate()
      const sessions = new Set(
        dispatchIds.flatMap((id) => db.getDispatchContextById(id)?.creator_orca_session_id ?? [])
      )
      for (const sessionId of sessions) {
        db.sessionWorkersListener?.(sessionId)
      }
    }
    db.workerAutoReleaseEnabled = () =>
      this.store?.getSettings?.()?.orchestrationWorkerAutoReleaseEnabled !== false
    if (this.store?.onSettingsChanged && !runtimesWatchingAutoReleaseSetting.has(this)) {
      runtimesWatchingAutoReleaseSetting.add(this)
      // Turning the setting off drops the timer; turning it on finds the deadlines still due.
      this.store.onSettingsChanged((updates, settings) => {
        if ('orchestrationCoordinatorReportIntervalMinutes' in updates) {
          this._orchestrationDb?.reports.configure(
            settings.orchestrationCoordinatorReportIntervalMinutes
          )
        }
        if ('orchestrationWorkerAutoReleaseEnabled' in updates && this._orchestrationDb) {
          getWorkerTerminalAutoReleaseScheduler(this).rearm()
        }
      })
    }
  }
}
