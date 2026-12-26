import type { PaneRestartWorker } from '../../terminal/lifecycle/pane-restart-worker'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { ClaudeResumeFolder } from '#shared/agent-launch/startup/claude-resume-folder'
import type { WindowsCodexRestartRefusal } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

export type PaneRestartSession = {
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
  followupPrompt?: string
  followupBeforePaste?: (ptyId: string) => Promise<string | undefined>
  sameAccount?: () => boolean
  assertBeforeFollowup?: () => void
  worker?: PaneRestartWorker
  alreadyAtRest?: boolean
  useSelectedAccount?: true
  reportAccountPrepFailure?: true
  claudeResumeFolder?: ClaudeResumeFolder
}

export type CorePaneRestartRefusal = WindowsCodexRestartRefusal

export type AgentPaneRestartRefusal =
  | CorePaneRestartRefusal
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
  | 'resume_save_failed'
  | 'resume_conflict'

export type PaneRestartResult<Refusal extends string = AgentPaneRestartRefusal> =
  | { ok: true; ptyId: string; keptOldAccount?: true; followupAccepted?: Promise<boolean> }
  | { ok: false; reason: Refusal }

export type AgentPaneRestartResult = PaneRestartResult<AgentPaneRestartRefusal>
