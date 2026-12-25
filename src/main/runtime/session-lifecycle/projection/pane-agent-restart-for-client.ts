import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getAiVaultAgentProviderSession } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { isAiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { pickPaneAgentRestartSession } from '../../../../shared/native-chat/agent-presence/pane-agent-restart-session'
import type { AgentPaneRestartRefusal } from './restart-agent-pane-in-place'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type {
  PaneAgentRestartRefusal,
  PaneAgentRestartRequest,
  PaneAgentRestartResult
} from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

export const HOST_RESTART_REFUSALS: Record<AgentPaneRestartRefusal, PaneAgentRestartRefusal> = {
  not_local: 'pane_unavailable',
  viewer_cannot_follow: 'pane_unavailable',
  saved_layout_differs: 'pane_unavailable',
  no_resume_command: 'no_launch_command',
  restart_unavailable: 'pane_unavailable',
  stale_pane: 'pane_unavailable',
  busy: 'held_elsewhere',
  restart_in_progress: 'held_elsewhere',
  resume_in_progress: 'held_elsewhere',
  shared_session: 'held_elsewhere',
  history_unavailable: 'no_history',
  wrong_successor: 'failed',
  preflight_failed: 'failed',
  foreground_unverified: 'failed',
  worker_unavailable: 'failed',
  turn_started: 'failed',
  timeout: 'failed',
  superseded: 'failed',
  resume_save_failed: 'failed',
  resume_conflict: 'failed',
  account_preparation_failed: 'failed',
  stop_failed: 'failed',
  create_failed: 'failed'
}

/** A paired client's Resume or Start new session, run by the host itself when no window of its own
 *  holds the pane: a serve host has none, and a desktop restarts only panes it has mounted. */
export abstract class OrcaRuntimeWithPaneAgentRestartForClient extends OrcaRuntimeWithRestartAgentPaneInPlace {
  async restartPaneAgentOnHost(
    handle: string,
    request: Omit<PaneAgentRestartRequest, 'paneKey'>
  ): Promise<PaneAgentRestartResult> {
    const { agent } = request
    if (!isTuiAgent(agent)) {
      return { ok: false, reason: 'no_launch_command' }
    }
    const pty = this.getLivePtyForHandle(handle)?.pty
    if (!pty?.connected) {
      return { ok: false, reason: 'pane_unavailable' }
    }
    let providerSession: AgentProviderSessionMetadata | null = null
    if (request.mode === 'resume') {
      providerSession = isResumableTuiAgent(agent)
        ? this.paneAgentRestartSession(pty, agent, request)
        : null
      if (!providerSession) {
        return { ok: false, reason: 'no_resume' }
      }
    }
    // The recipe saved with the selected session wins over the pane's, which may be another session's launch.
    const launchConfig = request.mode === 'resume' ? request.launchConfig : undefined
    const refusal = await this.hostPaneRestartRefusal(pty, providerSession?.id ?? null)
    const stop: { refused: PaneAgentRestartRefusal | null } = { refused: null }
    const result = await this.restartAgentPaneInPlace(
      pty.ptyId,
      { agent, providerSession, keepLaunchModel: true, ...(launchConfig ? { launchConfig } : {}) },
      undefined,
      () => {
        stop.refused = refusal()
        return !stop.refused
      }
    )
    if (result.ok) {
      return { ok: true }
    }
    return { ok: false, reason: stop.refused ?? HOST_RESTART_REFUSALS[result.reason] }
  }

  /** Checked inside the stop's own guard, so an agent that returns or is suspended meanwhile is still refused. */
  protected async hostPaneRestartRefusal(
    _pty: RuntimePtyWorktreeRecord,
    _sessionId: string | null
  ): Promise<() => PaneAgentRestartRefusal | null> {
    return () => null
  }

  /** The named conversation, keeping the transcript path the pane's own rows recorded for it. */
  protected paneAgentRestartSession(
    pty: RuntimePtyWorktreeRecord,
    agent: string,
    request: Pick<PaneAgentRestartRequest, 'sessionId' | 'transcriptPath'>
  ): AgentProviderSessionMetadata | null {
    const paneKey = this.paneOfPty(pty).paneKey
    const rows = paneKey
      ? this.getAgentStatusRowsForPane(paneKey).filter((row) => row.agentType === agent)
      : []
    const saved = paneKey
      ? this.getWorkspaceSessionForWorktree(pty.worktreeId)?.sleepingAgentSessionsByPaneKey?.[
          paneKey
        ]
      : undefined
    const candidates = [
      ...rows.map((row) => normalizeAgentProviderSession(row.providerSession)),
      saved?.agent === agent ? normalizeAgentProviderSession(saved.providerSession) : null
    ]
    const named =
      request.sessionId && isAiVaultAgent(agent)
        ? getAiVaultAgentProviderSession({
            agent,
            sessionId: request.sessionId,
            ...(request.transcriptPath ? { filePath: request.transcriptPath } : {})
          })
        : null
    return pickPaneAgentRestartSession(candidates, request.sessionId, named)
  }
}
