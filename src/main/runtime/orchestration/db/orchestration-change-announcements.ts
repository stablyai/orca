import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentActivityOrchestrationResult } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { createAgentOrchestrationChangeNotice } from '../../workspaces/persisted-surfaces/agent-orchestration-change-notice'
import { AgentOrchestrationSnapshotRevision } from '../../workspaces/persisted-surfaces/agent-orchestration-snapshot-revision'
import type { DispatchRowChange } from './worker-status-notice'
import type { OrchestrationDb } from './orchestration-db'
import type { WorkerTerminalAutoReleaseRearm } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'

export type OrchestrationChangeAudience = {
  getDb(): OrchestrationDb | null
  getStore(): Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null
  readLineageByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined
  workerProgressed(dispatchId: string): void
  workerStatusChanged(dispatchId: string | null, change: DispatchRowChange): void
  federatedWorkersChanged(dispatchIds: readonly string[]): void
  sessionWorkersChanged(sessionId: string): void
  repliesChanged(): void
  lineageChanged(): void
  rearmAutoRelease(options?: WorkerTerminalAutoReleaseRearm): void
}

/** Tells the database's readers what a write changed: worker status, lineage, a session's workers, deadlines. */
export class OrchestrationChangeAnnouncements {
  private readonly lineage: AgentOrchestrationSnapshotRevision
  private readonly noteLineageChanged: () => void
  private watchesAutoReleaseSetting = false

  constructor(private readonly audience: OrchestrationChangeAudience) {
    this.lineage = new AgentOrchestrationSnapshotRevision(() => audience.readLineageByPaneKey())
    this.noteLineageChanged = createAgentOrchestrationChangeNotice(() => audience.lineageChanged())
  }

  lineageSince(sinceRevision?: number): AgentActivityOrchestrationResult {
    return this.lineage.since(sinceRevision)
  }

  bind(db: OrchestrationDb): void {
    const { audience } = this
    // A worker can settle with no agent phase change (a failed start, a release); bots re-read.
    db.workerStatusListener = (dispatchId, change) => {
      if (change === 'progress' && dispatchId !== null) {
        audience.workerProgressed(dispatchId)
        return
      }
      audience.workerStatusChanged(dispatchId, change)
      this.lineage.invalidate()
      audience.repliesChanged()
      this.noteLineageChanged()
    }
    db.workerTerminalAutoReleaseListener = (options) => {
      if (audience.getDb() === db) {
        audience.rearmAutoRelease(options)
      }
    }
    db.sessionWorkersListener = (sessionId) => audience.sessionWorkersChanged(sessionId)
    // A paired server's changed verdict writes no row, so its readers are told here.
    db.federatedWorkersListener = (dispatchIds) => {
      audience.federatedWorkersChanged(dispatchIds)
      audience.repliesChanged()
      const sessions = new Set(
        dispatchIds.flatMap(
          (id) => db.dispatches.getDispatchContextById(id)?.creator_orca_session_id ?? []
        )
      )
      for (const sessionId of sessions) {
        db.sessionWorkersListener?.(sessionId)
      }
    }
    db.workerAutoReleaseEnabled = () =>
      audience.getStore()?.getSettings?.()?.orchestrationWorkerAutoReleaseEnabled !== false
    this.watchAutoReleaseSetting()
  }

  private watchAutoReleaseSetting(): void {
    const store = this.audience.getStore()
    if (!store?.onSettingsChanged || this.watchesAutoReleaseSetting) {
      return
    }
    this.watchesAutoReleaseSetting = true
    // Turning the setting off drops the timer; turning it on finds the deadlines still due.
    store.onSettingsChanged((updates) => {
      if ('orchestrationWorkerAutoReleaseEnabled' in updates && this.audience.getDb()) {
        this.audience.rearmAutoRelease({ sweepKeptLimit: true })
      }
    })
  }
}
