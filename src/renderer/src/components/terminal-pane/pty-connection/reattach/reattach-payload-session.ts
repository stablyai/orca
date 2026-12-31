import type { PaneSnapshotReplay } from '../pane-session-field-groups'
import type { ReattachGridFitSession } from './reattach-grid-fit'
import type { TerminalLaunchResultPolicySession } from '../startup/terminal-launch-result-policy'
import type { FreshSpawnFollowReset } from '../output/fresh-spawn-follow-reset'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type ReattachPayloadSession = PaneSnapshotReplay &
  ReattachGridFitSession &
  TerminalLaunchResultPolicySession &
  FreshSpawnFollowReset &
  Pick<
    ConnectPanePtySession,
    | 'mainStartAttach'
    | 'wokenFromSleep'
    | 'rememberReattachPayloadAgentSignal'
    | 'shouldPreserveAgentReattachModes'
    | 'sendFocusedReattachFocusInAfterReplay'
    | 'runtimeEnvironmentId'
    | 'buildColdRestoreAgentResumeStartup'
    | 'applyColdRestoreAgentResumeStartup'
    | 'keepResumeRecordAfterColdRestoreSpawn'
    | 'schedulePendingStartupCommandDelivery'
    | 'earlyOutput'
  >
