import { refusesPaneResume } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { TerminalLaunchResult } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentStatusIpcPayload,
  RefusedPaneResume
} from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type ConversationInOtherTerminalHost = {
  getAgentRowsForProviderSession(
    agent: RefusedPaneResume['agent'],
    providerSession: RefusedPaneResume['providerSession']
  ): AgentStatusIpcPayload[]
  getPtyForPane(paneKey: string): RuntimePtyWorktreeRecord | null
  /** The terminals the saved layout names for a pane, before it reattaches after a restart. */
  getSavedLayoutPtys(paneKey: string): readonly string[] | null
  readProcessStartedAt(ptyId: string, incarnationId: string | null | undefined): number | null
  getLaunchResult(ptyId: string): TerminalLaunchResult | undefined
  readPaneAgentIdentity(paneKey: string): Parameters<typeof refusesPaneResume>[0]
  probePtyLiveness(ptyId: string): Promise<boolean | null> | undefined
  checkHookAgentPresence(
    paneKey: string,
    exitedSince: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null> | undefined
}

/** Finds a conversation another pane may still be running, before a pane resumes it. */
export class ConversationInOtherTerminal {
  constructor(private readonly host: ConversationInOtherTerminalHost) {}

  /** Whether another local pane's terminal may still run this conversation. */
  async mayRun(session: RefusedPaneResume, ownPaneKey: string): Promise<boolean> {
    const rows = this.host
      .getAgentRowsForProviderSession(session.agent, session.providerSession)
      .filter(
        (row) =>
          !row.connectionId &&
          !row.structuredHost &&
          !row.paneSleep &&
          !isEquivalentPaneKey(row.paneKey, ownPaneKey)
      )
    const held = await Promise.all(rows.map((row) => this.terminalMayRunRowSession(row, session)))
    return held.includes(true)
  }

  /** The terminal decides, not the row, which outlives its agent. */
  private async terminalMayRunRowSession(
    row: AgentStatusIpcPayload,
    session: RefusedPaneResume
  ): Promise<boolean> {
    const pty = this.host.getPtyForPane(row.paneKey)
    // The saved layout names a surviving terminal before its pane reattaches after a restart.
    const ptyId = pty?.ptyId ?? this.host.getSavedLayoutPtys(row.paneKey)?.[0]
    if (!ptyId) {
      return false
    }
    const startedAt = this.host.readProcessStartedAt(ptyId, pty?.incarnationId)
    const describesReplacedProcess =
      startedAt !== null && (row.evidenceObservedAt ?? row.receivedAt) < startedAt
    const launch = this.host.getLaunchResult(ptyId)
    const resumed = launch?.savedResumeDecision
    if (
      describesReplacedProcess &&
      !(
        resumed?.verdict === 'admitted' &&
        // A pane whose user quit its agent came back as a plain shell, whatever was admitted.
        !refusesPaneResume(this.host.readPaneAgentIdentity(row.paneKey)) &&
        resumed.agent === session.agent &&
        agentProviderSessionsEqual(
          session.agent,
          // A restore that followed a moved conversation launched another session than it was asked for.
          launch?.resumeProviderSession ?? resumed.providerSession,
          session.providerSession
        )
      )
    ) {
      return false
    }
    if ((await this.host.probePtyLiveness(ptyId)) === false) {
      return false
    }
    // Until the resumed agent reports, a probe would find its predecessor gone and end this pane's agent.
    if (describesReplacedProcess) {
      return true
    }
    const presence = await this.host.checkHookAgentPresence(row.paneKey, 0)?.catch(() => null)
    return presence !== 'exited'
  }
}
