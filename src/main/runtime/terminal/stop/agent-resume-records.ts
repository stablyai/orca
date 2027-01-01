import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { commitRuntimeSessionEdit } from './worktree-terminal-stop'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import {
  type PaneLaunchConfigOf,
  type TrackedHookStatus,
  type HookResumeStatus,
  resumeStatusFromHookRow,
  matchesHookStatusClear,
  hookStatusResumeCommand
} from './hook-status-resume-records'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type {
  RefusedPaneResume,
  AgentStatusIpcPayload,
  AgentStatusClearIpcPayload
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { sleepingRecordsEquivalentIgnoringCaptureTime } from '#shared/agent-session/lifecycle/resume/agent-resume-record-equivalence'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { isPlainShell, type PtyLaunchFacts } from '../launch/launch-evidence'
import { applyWindowLayoutCommand } from '../layout/runtime-layout-apply'

export type AgentResumeRecordsHost = {
  getPtyRecordForPaneKey(paneKey: string): PtyLaunchFacts | null
  getStore(): RuntimeStore | null
  getTerminalWorktreeIdForPaneKey(paneKey: string): string | null
  getWorkspaceSessionHostIdForWorktree(worktreeId: string): WorkspaceSessionPartitionId
  getWorkspaceSessionHostIdsForTab(worktreeId: string, tabId: string): WorkspaceSessionPartitionId[]
  /** Main's word on the Orca launch running in this pane now; the one check every saved note passes. */
  getLaunchStatementForPaneKey: PaneLaunchConfigOf
}
/** The saved record that resumes each pane's agent, kept in step with its hook status. */
export class AgentResumeRecords {
  constructor(private readonly host: AgentResumeRecordsHost) {}

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  /** The status a later status without a provider session inherits it from. */
  previousStatusOf(paneKey: string): TrackedHookStatus | undefined {
    return this.previousHookStatusByPaneKey.get(paneKey)
  }

  /** Each pane's last hook status, which a status without a provider session inherits it from. */
  private readonly previousHookStatusByPaneKey = new Map<string, TrackedHookStatus>()

  private writes: Promise<void> = Promise.resolve()

  /** Capture after earlier status writes so their saved copy participates in exact cleanup. */
  readSaved(
    worktreeId: string,
    paneKey: string,
    /** A capture resolves its workspace's host once for every pane. */
    hostId = this.host.getWorkspaceSessionHostIdForWorktree(worktreeId)
  ): Promise<SleepingAgentSessionRecord | undefined> {
    return this.inOrder(
      async () => this.store?.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey?.[paneKey]
    )
  }

  /** A confirmed quit retires its saved recovery, which the next coalesced save persists; answers
   *  the record saved when it quit, read through the same host route. */
  retireExited(paneKey: string, exitedAt: number): SleepingAgentSessionRecord | undefined {
    this.previousHookStatusByPaneKey.delete(paneKey)
    const worktreeId = this.host.getTerminalWorktreeIdForPaneKey(paneKey)
    if (!worktreeId) {
      return undefined
    }
    const hostId = this.host.getWorkspaceSessionHostIdForWorktree(worktreeId)
    this.inOrder(async () => {
      this.store?.parts.sessionSnapshots.editSleepingAgentSession(
        paneKey,
        (saved) => (saved.updatedAt <= exitedAt ? null : undefined),
        hostId
      )
    }).catch((error) =>
      console.warn('[runtime] could not retire an exited agent resume record', error)
    )
    return this.store?.getWorkspaceSession(hostId).sleepingAgentSessionsByPaneKey?.[paneKey]
  }

  /** Forgets a pane's saved resume the host refused because a chat is its conversation's home,
   *  as a window does for its own panes; a host with no window has no one else to. */
  async forgetRefused(
    worktreeId: string,
    paneKey: string,
    refused: RefusedPaneResume,
    source?: SleepingAgentSessionRecord
  ): Promise<void> {
    await this.inOrder(() =>
      commitRuntimeSessionEdit(
        this.host.getStore,
        this.host.getWorkspaceSessionHostIdForWorktree(worktreeId),
        (session) => {
          const saved = session.sleepingAgentSessionsByPaneKey?.[paneKey]
          if (
            !source ||
            !refused.expectedSavedRecord ||
            saved?.paneKey !== refused.expectedSavedRecord.paneKey ||
            saved.capturedAt !== refused.expectedSavedRecord.capturedAt ||
            saved.updatedAt !== refused.expectedSavedRecord.updatedAt ||
            saved.connectionId !== source.connectionId ||
            !sleepingRecordsEquivalentIgnoringCaptureTime(saved, source) ||
            saved.agent !== refused.agent ||
            !agentProviderSessionsEqual(
              refused.agent,
              saved.providerSession,
              refused.providerSession
            )
          ) {
            return null
          }
          const { [paneKey]: _refused, ...kept } = session.sleepingAgentSessionsByPaneKey ?? {}
          return { ...session, sleepingAgentSessionsByPaneKey: kept }
        }
      )
    )
    const previous = this.previousHookStatusByPaneKey.get(paneKey)
    if (
      previous &&
      refused.expectedStatus &&
      previous.updatedAt <= refused.expectedStatus.receivedAt &&
      previous.stateStartedAt === refused.expectedStatus.stateStartedAt &&
      conversationAgentOf(previous.agentType) === refused.agent &&
      agentProviderSessionsEqual(refused.agent, previous.providerSession, refused.providerSession)
    ) {
      this.previousHookStatusByPaneKey.delete(paneKey)
    }
  }

  // Main records accepted status for its panes even without windows, preserving window resume rules; serialize writes so statuses read prior records.
  recordStatus(row: AgentStatusIpcPayload): void {
    // Capture the host's launch while it still owns the pane, including identity-only reports.
    if (
      row.providerSession?.id &&
      row.agentType &&
      !row.structuredHost &&
      isLocalHookConnectionId(row.connectionId)
    ) {
      const launch = this.host.getLaunchStatementForPaneKey(row.paneKey, row)
      const workspace = this.host.getTerminalWorktreeIdForPaneKey(row.paneKey) ?? row.worktreeId
      // A typed resume in a copy's own shell still inherits its environment after quit.
      if (
        workspace &&
        (launch || (launch === null && isPlainShell(this.host.getPtyRecordForPaneKey(row.paneKey))))
      ) {
        this.store?.parts.terminalConversationCopies?.remember(
          hostWorktreeTarget({ id: workspace, hostId: LOCAL_EXECUTION_HOST_ID }),
          row.agentType,
          row.providerSession.id,
          launch?.agentCopy
        )
      }
    }
    const status = resumeStatusFromHookRow(row, this.previousHookStatusByPaneKey.get(row.paneKey))
    if (!status) {
      return
    }
    this.previousHookStatusByPaneKey.set(row.paneKey, {
      ...status,
      stateStartedAt: row.stateStartedAt
    })
    this.inOrder(() => this.writeStatus(status)).catch((error) =>
      console.warn('[runtime] could not record an agent resume record', error)
    )
  }

  /** Runs `write` after every resume record write queued before it. */
  inOrder<T>(write: () => Promise<T>): Promise<T> {
    const written = this.writes.then(write)
    this.writes = written.then(
      () => {},
      () => {}
    )
    return written
  }

  /** A cleared status leaves the record alone (lost contact is no evidence), as in the window. */
  forgetStatus(clear: AgentStatusClearIpcPayload): void {
    if (!('paneKey' in clear)) {
      for (const [paneKey, status] of this.previousHookStatusByPaneKey) {
        if (matchesHookStatusClear(status, clear)) {
          this.previousHookStatusByPaneKey.delete(paneKey)
        }
      }
      return
    }
    const status = this.previousHookStatusByPaneKey.get(clear.paneKey)
    if (status && matchesHookStatusClear(status, clear)) {
      this.previousHookStatusByPaneKey.delete(clear.paneKey)
    }
  }

  private async writeStatus(status: HookResumeStatus): Promise<void> {
    const tabId = parsePaneKey(status.paneKey)?.tabId
    const worktreeId =
      status.worktreeId ?? this.host.getTerminalWorktreeIdForPaneKey(status.paneKey)
    if (!tabId || !worktreeId || !this.store) {
      return
    }
    const hostIdsFor = (workspace: string): WorkspaceSessionPartitionId[] =>
      this.host.getWorkspaceSessionHostIdsForTab(workspace, tabId)
    // Why: a paired server's panes are that server's; its own main records them.
    const hostId = hostIdsFor(worktreeId)[0]
    if (!hostId || parseExecutionHostId(hostId)?.kind === 'runtime') {
      return
    }
    const command = hookStatusResumeCommand({
      status,
      session: this.store.getWorkspaceSession(hostId),
      worktreeId,
      launchConfigOf: this.host.getLaunchStatementForPaneKey
    })
    if (command) {
      // Not this.applyLayoutCommand: this runs inside the resume-record queue, which that would await.
      await applyWindowLayoutCommand(this.store, hostIdsFor, command)
    }
  }
}
