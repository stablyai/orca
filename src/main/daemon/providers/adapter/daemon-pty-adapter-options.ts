import type { ParsedDaemonPid } from '../../endpoint/identity/daemon-pid-file-parse'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { HistoryRecoveryFreeze } from '../../history/storage/terminal-history-recovery-quarantine'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { ReadRunningWslDistros } from '../wsl/daemon-wsl-pane-exit'
import type { WslPaneBootIdentity } from '../wsl/daemon-wsl-pane-boot-identity'

export type PendingDaemonSpawnOperation = {
  exitsBySessionId: Map<string, Omit<DaemonPtyRouterExitEvent, 'id'>[]>
  ignoredExitIncarnationIds: Set<string>
  ignoreNextExit: boolean
}

export type HistoryRecoveryContext = {
  freeze: HistoryRecoveryFreeze | null
  unreadableSessionId: string | null
  /** The files were read and are bad, not merely locked or out of reach. */
  damaged: boolean
  identityChanged: boolean
}

export type FullSaveOptions = {
  teardown: boolean
  /** From the save every few seconds, not from a screen read, Sleep or quit. */
  periodic?: boolean
  tryOnce?: boolean
  forceLiveSnapshot?: boolean
  requireContinuityProof?: boolean
  keepLogUnlessDurable?: boolean
  holdsDeepSlot?: boolean
  /** After this time the newest rows are saved without the older ones they would be joined to. */
  joinsUntil?: number
}

export type SnapshotCheckpointResult = {
  checkpoint: HistoryCheckpointResult
  snapshot: NonNullable<TakePendingOutputResult['snapshot']> | null
}

export type DaemonIdentityChangeEvent = {
  previous: DaemonEndpointIdentity
  current: DaemonEndpointIdentity
}

export type DaemonIdleRetirementResult =
  | { state: 'retiring' }
  | { state: 'busy'; liveSessions: number | null; admissionReopened?: true }
  | { state: 'unsupported' }
  | { state: 'unverifiable' }

export type DaemonPtyAdapterOptions = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  /** The record already read from `pidPath`; without it the constructor reads the file synchronously. */
  pidRecord?: ParsedDaemonPid | null
  profileScope?: string
  protocolVersion?: number
  historyPath?: string
  runtimeDir?: string
  packagedAppVersion?: string | null
  respawn?: (reason: DaemonRespawnReason) => Promise<void | (() => void)>
  /** Invoked on every authenticated hello so lifecycle trackers can revive reconnected survivors. */
  onAuthenticatedIdentity?: (identity: DaemonEndpointIdentity) => void
  /** Invoked when a daemon accepts shutdownIfIdle so its orderly exit is never reported as died_respawn. */
  onIdleRetirementAccepted?: (identity: DaemonEndpointIdentity) => void
  /** Whether this daemon, not answering, handed its terminals over and left; it then lists none. */
  hasHandedOver?: (
    client: DaemonClient,
    lastIdentity: () => DaemonEndpointIdentity | null
  ) => Promise<boolean>
  /** Test seam; production reads the shared, coalesced `wsl --list --running`. */
  readRunningWslDistros?: ReadRunningWslDistros
  /** Test seam; production asks systemd, on Linux only. */
  readHostStopping?: () => Promise<boolean>
  /** Test seam; production reads each distro's boot id through the background-work gate. */
  wslBridgeBootIdentity?: WslPaneBootIdentity
  /** Test seam; delays before each reconnect attempt to a dead daemon that cannot respawn. */
  preservedEndpointLossProbeDelaysMs?: readonly number[]
  /** Test seam; whether a preserved daemon's process is proven gone, given its last pid. */
  preservedDaemonExited?: (pid: number | undefined) => boolean
}

export type DaemonRespawnReason =
  | 'daemon_died'
  | 'unhealthy_resolver'
  | 'stale_bundle'
  | 'severed_tcc_attribution'
  | 'failed_health_check'
