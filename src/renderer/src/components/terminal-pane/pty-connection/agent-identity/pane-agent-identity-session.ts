import type { PaneAgentIdentity } from './pane-agent-identity-members'
import type { PaneAgentShellLifecycleSession } from './pane-agent-shell-lifecycle'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type PaneAgentIdentitySession = PaneAgentIdentity &
  PaneAgentShellLifecycleSession &
  Pick<
    ConnectPanePtySession,
    | 'paneStartup'
    | 'worktreeConnectionId'
    | 'executionHostId'
    | 'remotePtyIncarnationId'
    | 'agentCompletionCoordinator'
    | 'predictiveEcho'
    | 'clearCommandInferredPaneAgentAfterPtySideEffects'
    | 'flushPendingInterruptInference'
    | 'dropCommandFinishedStatusIfSameTurn'
    | 'commandInferredPaneAgent'
    | 'neutralTerminalTitle'
    | 'manager'
  >
