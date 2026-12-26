import type { PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type PanePredictiveEchoControllerSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'executionHostId' | 'ownerContext' | 'runtimeEnvironmentId' | 'predictiveEcho'
  >
