import type { KeptCodexRestartSettleSession } from './kept-codex-restart-settle'
import type { PanePtyIdentity } from '../pane-session-field-groups'
import type { PaneStartRetrySession } from './deferred-spawn-release'
import type { TerminalLaunchResultPolicySession } from '../startup/terminal-launch-result-policy'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

export type FreshSpawnStartSession = KeptCodexRestartSettleSession &
  PanePtyIdentity &
  PaneStartRetrySession &
  TerminalLaunchResultPolicySession &
  Pick<
    ConnectPanePtySession,
    | 'clearPaneMode2031State'
    | 'clearHiddenOutputRestoreState'
    | 'resetFreshSpawnFollowOutput'
    | 'groundInputModesForNewProcess'
    | 'prepareFreshShellViewportForSpawn'
    | 'clearRegisteredStartupLaunchConfig'
    | 'claimPendingReplacedPtyId'
    | 'keepPaneResumeHandle'
    | 'worktreeConnectionId'
    | 'keepResumeRecordAfterColdRestoreSpawn'
    | 'reconcilePtySizeAfterSpawn'
    | 'pendingSpawnKey'
    | 'terminalRecoveryGeneration'
    | 'terminalRecoveryInstance'
  >
