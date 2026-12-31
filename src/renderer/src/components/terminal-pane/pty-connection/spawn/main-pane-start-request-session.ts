import type { PaneStartGate, PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'

export type MainPaneStartSession = PaneSessionBase &
  PaneStartGate &
  Pick<
    ConnectPanePtySession,
    | 'pendingReplacedPtyId'
    | 'mainPaneStartOnReveal'
    | 'wakeHibernatedAgentPane'
    | 'startFreshSpawn'
    | 'deferredSpawn'
    | 'transportStreamGeneration'
    | 'paneStartup'
    | 'writeReplayData'
  >

export type MainPaneStartThenAttachSession = DeferredSessionReattachConnectSession &
  MainPaneStartSession &
  Pick<ConnectPanePtySession, 'resetFreshSpawnFollowOutput'>
