import type { PanePtyExit } from './pane-pty-exit'
import type { PaneSessionBase, PaneStartGate } from '../pane-session-field-groups'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'
import type { PaneAgentCompletionSession } from '../agent-identity/pane-agent-completion'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HiddenAgentResumeDeferral } from '../spawn/hidden-agent-resume-deferral'
import type { HibernatedPaneWake } from './hibernated-pane-wake'

export type PanePtyExitStateSession = PaneSessionBase &
  PanePtyExit &
  Pick<ConnectPanePtySession, 'manager' | 'spawnedFreshPtyId'>

export type PanePtyExitSession = PanePtyExitStateSession &
  DeferredSessionReattachConnectSession &
  PaneAgentCompletionSession &
  HiddenAgentResumeDeferral &
  PaneStartGate &
  HibernatedPaneWake &
  Pick<
    ConnectPanePtySession,
    | 'hiddenRestore'
    | 'restoreFlood'
    | 'processExitStateByPtyId'
    | 'rendererSequence'
    | 'predictiveEcho'
    | 'currentProcessExitState'
    | 'agentCompletionCoordinator'
    | 'dropSideEffectFactConsumer'
    | 'releaseHiddenRendererPtyDelivery'
    | 'clearPanePtyFitBinding'
    | 'projectRuntime'
    | 'reportError'
    | 'clearExitedPanePtyLayoutBinding'
    | 'writeInputModeGround'
    | 'isNativeWindowsConpty'
    | 'hadExistingPaneTransportAtConnect'
    | 'restoredPtyIdForTransport'
    | 'lastTerminalInputAt'
    | 'hasReceivedPtyOutput'
    | 'restartReplacementPtyId'
    | 'waitTeardowns'
    | 'spawnColdRestoreAgentResume'
    | 'writeHeldOutputOfEndedPty'
  >
