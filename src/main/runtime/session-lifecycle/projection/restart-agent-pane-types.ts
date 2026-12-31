import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ClaudeResumeFolder } from '../../../../shared/agent-launch/startup/claude-resume-folder'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type PaneRestartSession = {
  onHold?: (reason: TerminalHoldReason) => void
  manualMove?: {
    readonly busy: boolean
    stopBegan: boolean
    current: () => boolean
    beforeStop: () => AgentPaneRestartRefusal | null
    signal: AbortSignal
    unconfirmed: () => void
  }
  agent: TuiAgent
  providerSession: AgentProviderSessionMetadata | null
  /** The launch recipe to resume with when the pane's own was retired by the agent's exit. */
  launchConfig?: NonNullable<RuntimePtyWorktreeRecord['launchConfig']>
  /** A chat's own restart resumes with the model it was launched with; account moves keep the recipe as is. */
  keepLaunchModel?: boolean
  followupPrompt?: string
  followupBeforePaste?: (ptyId: string) => Promise<string | undefined>
  sameAccount?: () => boolean
  assertBeforeFollowup?: () => void
  worker?: PaneRestartWorker
  alreadyAtRest?: boolean
  useSelectedAccount?: true
  pinDestination?: true
  /** The window asked for an open prompt editor before it sent this restart. */
  promptEditorChecked?: true
  claudeResumeFolder?: ClaudeResumeFolder
}

export type AgentPaneRestartRefusal =
  /** Not a live terminal of this host's own (an SSH relay or another server's pane). */
  | 'not_local'
  /** A client viewing the pane would be left on a dead pane by an older Orca. */
  | 'viewer_cannot_follow'
  | 'no_resume_command'
  | 'wrong_successor'
  | 'restart_in_progress'
  | 'resume_in_progress'
  | 'shared_session'
  | 'preflight_failed'
  | 'history_unavailable'
  | 'foreground_unverified'
  | 'stale_pane'
  | 'worker_unavailable'
  | 'turn_started'
  | 'timeout'
  | 'superseded'
  | 'restart_unavailable'
  | 'resume_save_failed'
  | 'resume_conflict'
  | 'account_preparation_failed'
  | 'unsent_input'
  | 'busy'
  /** The saved layout gives the pane to another terminal or lacks its tab: the binding retire after
   *  the stop would refuse, leaving no replacement. */
  | 'saved_layout_differs'
  /** The stop was sent but its exit unconfirmed: the terminal may still end, with no replacement. */
  | 'stop_failed'
  /** Stopped, but no new terminal took the pane: it is left as a slept pane, so its next view
   *  starts it afresh and resumes the conversation. */
  | 'create_failed'

export type AgentPaneRestartResult =
  | {
      ok: true
      ptyId: string
      keptOldAccount?: true
      withoutScreen?: true
      followupAccepted?: Promise<boolean>
    }
  | { ok: false; reason: AgentPaneRestartRefusal }
