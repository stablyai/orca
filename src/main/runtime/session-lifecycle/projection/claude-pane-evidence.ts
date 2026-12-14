import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeTerminalAttention } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { isClaudePaneIdleForSwitch } from './claude-host-account-switch'
import { hasUnsettledOrUnknownDispatch } from '../../../../shared/agent-status/lifecycle/agent-account-switch-idle'
import { resolveObservedAgentStatusBinding } from '../../../ipc/agent-hooks/agent-status-ipc-boundary'

export type ClaudePane = {
  pty: RuntimePtyWorktreeRecord
  paneKey: string
  session: AgentProviderSessionMetadata | null
}

/** What this host knows about its own Claude terminals: the conversation each runs, and whether it is idle. */
export abstract class OrcaRuntimeWithClaudePaneEvidence extends OrcaRuntimeWithRestartAgentPaneInPlace {
  abstract getTerminalAttention(ptyId: string): RuntimeTerminalAttention
  /** Panes this host restarted, until their own status row names the conversation again. */
  protected readonly restartedClaudePanes = new Map<
    string,
    /** `undefined`: switches kept landing while it restarted, so its account is unknown. */
    { session: AgentProviderSessionMetadata; accountId: string | null | undefined }
  >()

  protected claudePaneOf(pty: RuntimePtyWorktreeRecord): ClaudePane | null {
    const recorded = this.paneOfPty(pty).paneKey
    // SSH relay, other servers' and WSL terminals keep their own logins.
    if (pty.connectionId !== null || isRemoteRuntimePtyId(pty.ptyId) || pty.isWsl || !recorded) {
      return null
    }
    const row = this.getAgentStatusRowsForPane(recorded).find(
      (candidate) => candidate.agentType === 'claude'
    )
    if (row?.structuredHost) {
      return null
    }
    const record = this.getWorkspaceSessionForWorktree(pty.worktreeId)
      ?.sleepingAgentSessionsByPaneKey?.[recorded]
    const savedSession = record?.agent === 'claude' ? record.providerSession : undefined
    const rowSession = normalizeAgentProviderSession(row?.providerSession)
    // A launch-seeded row repeats the resumed session's old transcript; only a hook names the new folder.
    if (rowSession && !row?.providerSessionOnly) {
      this.restartedClaudePanes.delete(pty.ptyId)
    }
    const session =
      this.restartedClaudePanes.get(pty.ptyId)?.session ??
      rowSession ??
      normalizeAgentProviderSession(savedSession)
    if (!row && !session && pty.launchAgent !== 'claude' && pty.foregroundAgent !== 'claude') {
      return null
    }
    return { pty, paneKey: `${pty.worktreeId}\0${recorded}`, session: session ?? null }
  }

  /** Whether `pty` may move under Ask now; Keep, set since the plan, stops it before its stop. */
  protected claudePaneIdleForAsk(pty: RuntimePtyWorktreeRecord, sessionId: string): boolean {
    const recorded = this.paneOfPty(pty).paneKey
    if (!recorded || this.store?.getSettings().claudeAccountSwitchRunningSessions === 'keep') {
      return false
    }
    const handle = this.handleByPtyId.get(pty.ptyId)
    const observed = this.readObservedAgentStatusPaneIdentityFn(recorded)
    // A hydrated row, or one an earlier process in this pane sent, says nothing about this one.
    const binding =
      observed.kind === 'observed'
        ? resolveObservedAgentStatusBinding(recorded, this, observed)
        : undefined
    // Input into a process main only attached to (after a restart) went unrecorded: it may hold a draft.
    const live =
      binding &&
      binding.kind !== 'unresolved' &&
      binding.terminalHandle === handle &&
      this.terminalRunFacts.readProcessStartedAt(pty.ptyId, pty.incarnationId) !== null
    return isClaudePaneIdleForSwitch(
      this.getAgentStatusRowsForPane(recorded),
      sessionId,
      live ? handle : undefined,
      this.getAgentStatusOrchestrationContextForPaneKey(recorded),
      () => this.getTerminalAttention(pty.ptyId)
    )
  }

  /** A replacement this host just resumed at rest, that nobody has typed into, viewed or dispatched to. */
  protected claudeReplacementUntouched(pty: RuntimePtyWorktreeRecord): boolean {
    const recorded = this.paneOfPty(pty).paneKey
    if (!recorded || this.store?.getSettings().claudeAccountSwitchRunningSessions === 'keep') {
      return false
    }
    const { lastInputAt, shownRemotely } = this.getTerminalAttention(pty.ptyId)
    return (
      lastInputAt === null &&
      !shownRemotely &&
      this.terminalRunFacts.readProcessStartedAt(pty.ptyId, pty.incarnationId) !== null &&
      !hasUnsettledOrUnknownDispatch({
        orchestration: this.getAgentStatusOrchestrationContextForPaneKey(recorded)
      })
    )
  }
}
