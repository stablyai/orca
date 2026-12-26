import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  isResumableTuiAgent,
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getAiVaultAgentProviderSession } from '../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import { isAiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { pickPaneAgentRestartSession } from '../../../../shared/native-chat/agent-presence/pane-agent-restart-session'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentPaneRestartRefusal } from './restart-agent-pane-types'
import type { PaneRestarts } from '../pane-restarts-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  paneHoldsRestartTerminal,
  type PaneAgentRestartRefusal,
  type PaneAgentRestartRequest,
  type PaneAgentRestartResult
} from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

export const HOST_RESTART_REFUSALS: Record<AgentPaneRestartRefusal, PaneAgentRestartRefusal> = {
  not_local: 'pane_unavailable',
  viewer_cannot_follow: 'pane_unavailable',
  saved_layout_differs: 'pane_unavailable',
  no_resume_command: 'no_launch_command',
  wrong_successor: 'failed',
  restart_in_progress: 'held_elsewhere',
  resume_in_progress: 'held_elsewhere',
  shared_session: 'held_elsewhere',
  preflight_failed: 'failed',
  history_unavailable: 'failed',
  foreground_unverified: 'failed',
  stale_pane: 'pane_unavailable',
  worker_unavailable: 'pane_unavailable',
  turn_started: 'failed',
  timeout: 'failed',
  superseded: 'failed',
  restart_unavailable: 'pane_unavailable',
  resume_save_failed: 'failed',
  resume_conflict: 'held_elsewhere',
  account_preparation_failed: 'failed',
  busy: 'held_elsewhere',
  stop_failed: 'failed',
  create_failed: 'failed'
}

export type PaneAgentClientRestartsHost = {
  getLivePty(handle: string): RuntimePtyWorktreeRecord | undefined
  paneKeyOf(pty: RuntimePtyWorktreeRecord): string | null
  statusRowsOf(paneKey: string): AgentStatusIpcPayload[]
  savedSessionOf(worktreeId: string, paneKey: string): SleepingAgentSessionRecord | undefined
  restart: PaneRestarts['restartAgentPaneInPlace']
  /** A Ctrl+Z'd agent still holds its session until `fg`: a Resume would run it twice. */
  isSuspended(ptyId: string): Promise<boolean>
}

/** A paired client's Resume or Start new session, run by the host itself when no window of its own
 *  holds the pane: a serve host has none, and a desktop restarts only panes it has mounted. */
export class PaneAgentClientRestarts {
  constructor(private readonly host: PaneAgentClientRestartsHost) {}

  async restartOnHost(
    handle: string,
    request: Omit<PaneAgentRestartRequest, 'paneKey'>
  ): Promise<PaneAgentRestartResult> {
    const { agent } = request
    if (!isTuiAgent(agent)) {
      return { ok: false, reason: 'no_launch_command' }
    }
    const pty = this.host.getLivePty(handle)
    const target = {
      ptyId: pty?.ptyId ?? null,
      live: Boolean(pty?.connected),
      restartPending: false
    }
    if (!paneHoldsRestartTerminal(request.expectedTerminal, target)) {
      return { ok: false, reason: 'failed' }
    }
    if (!pty?.connected) {
      return { ok: false, reason: 'pane_unavailable' }
    }
    let providerSession: AgentProviderSessionMetadata | null = null
    if (request.mode === 'resume') {
      if (await this.host.isSuspended(pty.ptyId)) {
        return { ok: false, reason: 'suspended' }
      }
      providerSession = isResumableTuiAgent(agent) ? this.restartSession(pty, agent, request) : null
      if (!providerSession) {
        return { ok: false, reason: 'no_resume' }
      }
    }
    // A fresh terminal (after an Orca restart), or one another agent launched, holds no recipe for this agent:
    // the saved one keeps the model and flags.
    const ownRecipe = pty.launchConfig && (!pty.launchAgent || pty.launchAgent === agent)
    const launchConfig = ownRecipe ? undefined : request.launchConfig
    const result = await this.host.restart(pty.ptyId, {
      agent,
      providerSession,
      keepLaunchModel: true,
      ...(launchConfig ? { launchConfig } : {})
    })
    return result.ok ? { ok: true } : { ok: false, reason: HOST_RESTART_REFUSALS[result.reason] }
  }

  /** The named conversation, keeping the transcript path the pane's own rows recorded for it. */
  restartSession(
    pty: RuntimePtyWorktreeRecord,
    agent: string,
    request: Pick<PaneAgentRestartRequest, 'sessionId' | 'transcriptPath'>
  ): AgentProviderSessionMetadata | null {
    const paneKey = this.host.paneKeyOf(pty)
    const rows = paneKey
      ? this.host.statusRowsOf(paneKey).filter((row) => row.agentType === agent)
      : []
    const saved = paneKey ? this.host.savedSessionOf(pty.worktreeId, paneKey) : undefined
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
