import type { PaneStartGate, PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'
import type { takeRequestedPaneWake } from './deferred-spawn-release'

export type MainPaneStartHandlers = {
  restoring?: boolean
  requested?: ReturnType<typeof takeRequestedPaneWake>
  /** Runs once main's start for the pane ends: the pane is bound to its terminal. */
  attach: () => void
  /** Main handed a twin's start back: start it as today. */
  today?: () => void
  /** Main refused the start, or showed it failed. */
  refused?: (reason?: string) => void
  /** Main started nothing: the pane's start ran its course and its terminal ended. */
  exited?: () => void
  /** The start waits for its sleeping recipe VM or idle-stopped host, or no longer does. */
  hostWait?: (waiting: boolean) => void
}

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
  > & { mainPaneStartRequestInFlight?: boolean }

export type MainPaneStartThenAttachSession = DeferredSessionReattachConnectSession &
  MainPaneStartSession &
  Pick<ConnectPanePtySession, 'resetFreshSpawnFollowOutput'>
