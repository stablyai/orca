import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { PaneAttachAttempt, PaneSessionBase } from '../pane-session-field-groups'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type DeferredSessionReattachConnectSession = PaneSessionBase &
  PaneAttachAttempt &
  Pick<
    ConnectPanePtySession,
    | 'pendingSpawnDeferral'
    | 'enterSpawnDeferredSleep'
    | 'mergeStartupEnvWithPaneIdentity'
    | 'startFreshColdRestoreAgentResume'
    | 'startFreshSpawn'
  >

/**
 * `afterMainStart` attaches to the terminal main just started for the pane.
 * `startIfGone` marks that start as only presumed, so a missing terminal still asks main for one.
 */
export type ReattachOptions = {
  resumeWithCommand?: ColdRestoreAgentResumeStartup
  afterMainStart?: true
  startIfGone?: true
  userAct?: true
  wslUserAct?: true
}
