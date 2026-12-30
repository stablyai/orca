import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import { reportedLaunchStatement, type PtyLaunchFacts } from '../launch/launch-evidence'
import type { AgentResumeRecords } from './agent-resume-records'
import { quitResumeRecords, resumeStatusFromHookRow } from './hook-status-resume-records'

export type QuitResumeCaptureHost = {
  readProviderSessionRows(): readonly AgentStatusIpcPayload[]
  createTerminalIdentityReadContext(): TerminalIdentityReadContext
  hasLiveTerminalForPaneKey(paneKey: string, context: TerminalIdentityReadContext): boolean
  readPaneAgentIdentity(
    paneKey: string,
    savedRecord?: SleepingAgentSessionRecord
  ): ReturnType<typeof paneAgentIdentity>
  getTerminalWorktreeIdForPaneKey(paneKey: string): string | null
  getPtyRecordForPaneKey(
    paneKey: string,
    context: TerminalIdentityReadContext
  ): PtyLaunchFacts | null
}

/** Records what resumes the agents still running when the app quits. */
export class QuitResumeCapture {
  constructor(
    private readonly host: QuitResumeCaptureHost,
    private readonly records: AgentResumeRecords
  ) {}

  /** The quit capture of the agents of the panes one partition holds. */
  recordsFor(session: WorkspaceSessionState): SleepingAgentSessionRecord[] {
    const providerRows = this.host.readProviderSessionRows()
    const savedRecords = Object.values(session.sleepingAgentSessionsByPaneKey ?? {})
    if (providerRows.length === 0 && savedRecords.length === 0) {
      return []
    }
    // A saved-only pane quits only while its terminal runs; an asleep pane keeps its sleep record
    // and a live checkpoint stays as saved, as main leaves both. One identity read for every pane.
    const context = this.host.createTerminalIdentityReadContext()
    const paneKeys = new Set([
      ...providerRows.map((row) => row.paneKey),
      ...savedRecords
        .filter(
          (saved) =>
            saved.origin !== 'live' && this.host.hasLiveTerminalForPaneKey(saved.paneKey, context)
        )
        .map((saved) => saved.paneKey)
    ])
    if (paneKeys.size === 0) {
      return []
    }
    const statuses = [...paneKeys].flatMap((paneKey) => {
      const identity = this.host.readPaneAgentIdentity(
        paneKey,
        session.sleepingAgentSessionsByPaneKey?.[paneKey]
      )
      if (!identity || identity.ended || identity.executionHost === 'shared') {
        return []
      }
      const status = resumeStatusFromHookRow(
        identity.status,
        this.records.previousStatusOf(paneKey)
      )
      return status ? [status] : []
    })
    return quitResumeRecords({
      statuses,
      session,
      worktreeIdOf: (paneKey) => this.host.getTerminalWorktreeIdForPaneKey(paneKey),
      launchConfigOf: (paneKey, report, atRest) =>
        reportedLaunchStatement(
          this.host.getPtyRecordForPaneKey(paneKey, context),
          report,
          session.sleepingAgentSessionsByPaneKey?.[paneKey],
          atRest
        ),
      capturedAt: Date.now()
    })
  }
}
