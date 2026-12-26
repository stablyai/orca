import type { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  WorktreeSleepResumeCapture,
  WorktreeSleepResumeRecorder
} from '../../terminal/stop/worktree-sleep-resume-records'
import type { AgentPaneRestartResult } from './restart-agent-pane-types'
import { withoutStoppedTerminal } from './stopped-pane-terminal'

export type RestartedPaneRowsHost = {
  readonly snapshots: MobileSessionSnapshotsByWorktree
  storeSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): unknown
  scheduleTabsChanged(worktreeId: string): void
  storedBindingOf(pane: {
    worktreeId: string
    tabId: string
    leafId: string
  }): string | null | undefined
  persistResumeRecord: WorktreeSleepResumeRecorder['persist']
}

/** The tab rows of a pane whose agent is restarted in place. */
export class RestartedPaneRows {
  constructor(private readonly host: RestartedPaneRowsHost) {}

  wasActive(worktreeId: string, tabId: string, leafId: string) {
    return (
      this.host.snapshots
        .get(worktreeId)
        ?.tabs.some(
          (t) =>
            t.type === 'terminal' && t.parentTabId === tabId && t.leafId === leafId && t.isActive
        ) === true
    )
  }

  // Left as a slept pane is: its next view starts it afresh and resumes the conversation.
  async leaveSlept(
    paneRef: { worktreeId: string; tabId: string; leafId: string },
    ptyId: string,
    resumeRecord: WorktreeSleepResumeCapture | null
  ): Promise<AgentPaneRestartResult> {
    const { worktreeId, tabId, leafId } = paneRef
    // A closed tab or a successor terminal owns the pane now: its saved state stays theirs.
    const bound = this.host.storedBindingOf(paneRef)
    if (bound === null || (bound !== undefined && bound !== ptyId)) {
      return { ok: false, reason: 'create_failed' }
    }
    if (resumeRecord) {
      await this.host.persistResumeRecord(worktreeId, resumeRecord, [ptyId])
    }
    const snapshot = this.host.snapshots.get(worktreeId)
    const next = snapshot && withoutStoppedTerminal(snapshot, tabId, leafId, ptyId)
    if (next) {
      this.host.storeSnapshot(worktreeId, next)
      this.host.scheduleTabsChanged(worktreeId)
    }
    return { ok: false, reason: 'create_failed' }
  }
}
