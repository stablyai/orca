import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentProcessVerdict } from '#shared/agent-status/process/agent-process-presence'
import type { PtyLaunchFacts } from '../launch/launch-evidence'
import type { AgentResumeRecords } from './agent-resume-records'
import {
  applyWorktreeSleepResumeRecords,
  captureWorktreeSleepResumeRecords,
  paneSleepResumeTarget,
  type WorktreeSleepResumeCapture,
  type WorktreeSleepResumeRecorder
} from './worktree-sleep-resume-records'

type ReadIdentity = NonNullable<
  Parameters<typeof captureWorktreeSleepResumeRecords>[0]['readIdentity']
>

export type WorktreeSleepResumeCapturerHost = {
  collectPaneKeysForPty(ptyId: string): Set<string>
  getLaunchFacts(ptyId: string): PtyLaunchFacts | undefined
  getAgentPresenceCheck():
    | ((
        paneKey: string,
        exitedSince?: number,
        options?: { settleForSleep?: true }
      ) => Promise<AgentProcessVerdict | null>)
    | null
  readProviderSessionRows(paneKey: string): readonly AgentStatusIpcPayload[]
  readPaneAgentIdentity(
    paneKey: string,
    savedRecord?: SleepingAgentSessionRecord | null
  ): ReturnType<ReadIdentity>
  getWorkspaceSessionHostIdForWorktree(worktreeId: string): WorkspaceSessionPartitionId
  commitSessionEdit(
    hostId: WorkspaceSessionPartitionId,
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void>
}

/** Records what resumes a worktree's agents when the host puts its terminals to sleep. */
export class WorktreeSleepResumeCapturer implements WorktreeSleepResumeRecorder {
  constructor(
    private readonly host: WorktreeSleepResumeCapturerHost,
    private readonly records: AgentResumeRecords
  ) {}

  /** Whether a sleep could resume this terminal's agent, read without probing its process. */
  mayResume(ptyId: string): boolean {
    return [...this.host.collectPaneKeysForPty(ptyId)].some(
      (paneKey) => paneSleepResumeTarget(this.host.readPaneAgentIdentity(paneKey)) !== null
    )
  }

  async capture(
    worktreeId: string,
    ptyIds: ReadonlySet<string>
  ): Promise<WorktreeSleepResumeCapture> {
    const paneKeysByPtyId = new Map(
      [...ptyIds].map((ptyId) => [ptyId, this.host.collectPaneKeysForPty(ptyId)])
    )
    // Settle every pane's exit proof at once, so their process-table reads coalesce.
    const paneKeys = new Set([...paneKeysByPtyId.values()].flatMap((keys) => [...keys]))
    const settle = this.host.getAgentPresenceCheck()
    if (settle) {
      await Promise.all([...paneKeys].map((key) => settle(key, 0, { settleForSleep: true })))
    }
    const hostId = this.host.getWorkspaceSessionHostIdForWorktree(worktreeId)
    return captureWorktreeSleepResumeRecords({
      worktreeId,
      paneKeysByPtyId,
      launchByPtyId: new Map([...ptyIds].map((ptyId) => [ptyId, this.host.getLaunchFacts(ptyId)])),
      previousStatusOf: (paneKey) => this.records.previousStatusOf(paneKey),
      readRowsForPane: (paneKey) => this.host.readProviderSessionRows(paneKey),
      readSavedRecord: (paneKey) => this.records.readSaved(worktreeId, paneKey, hostId),
      readIdentity: (paneKey, savedRecord) => this.host.readPaneAgentIdentity(paneKey, savedRecord),
      checkAgentPresence: (paneKey, since) =>
        this.host.getAgentPresenceCheck()?.(paneKey, since) ?? Promise.resolve(null),
      capturedAt: Date.now()
    })
  }

  async persist(
    worktreeId: string,
    capture: WorktreeSleepResumeCapture,
    stoppedPtyIds: string[]
  ): Promise<void> {
    const commit = (): Promise<void> =>
      this.host.commitSessionEdit(
        this.host.getWorkspaceSessionHostIdForWorktree(worktreeId),
        (session) => applyWorktreeSleepResumeRecords(session, capture, stoppedPtyIds)
      )
    try {
      // A status accepted before the sleep is saved is written before it, as in the window.
      await this.records.inOrder(commit)
    } catch (error) {
      // Why: the PTYs already stopped; a lost record costs the resume, not the sleep.
      console.error('[runtime] could not record slept agent sessions', { worktreeId, error })
    }
  }
}
