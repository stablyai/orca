import type { PaneAttachAttempt, PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type DeferredSessionReattachConnectSession = PaneSessionBase &
  PaneAttachAttempt &
  Pick<
    ConnectPanePtySession,
    | 'terminalRecoveryGeneration'
    | 'pendingSpawnDeferral'
    | 'enterSpawnDeferredSleep'
    | 'mergeStartupEnvWithPaneIdentity'
    | 'startFreshColdRestoreAgentResume'
    | 'startFreshSpawn'
  >
