import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity, DaemonRuntime } from '../protocol/daemon-hello-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import type { DaemonReplaceReason } from '#shared/telemetry/daemon-lifecycle-telemetry'
import type { PtyProcessCeilingState } from '#shared/terminal/pty/native-process/pty-process-ceiling-state'
import type { DaemonRespawnThrottle } from './daemon-respawn-throttle'

export type DaemonConnectionInfo = {
  socketPath: string
  tokenPath: string
}

export type DaemonPidFile = {
  pid: number
  startedAtMs: number | null
  entryPath?: string
  appVersion?: string
  launchNonce?: string
  linuxStartTicks?: string
  bootId?: string
  /** Forking app's binary — macOS pins the daemon's TCC responsible process to it (STA-3491). */
  spawnerExecPath?: string
  /** Detected systemd scope; null means none, absent means legacy or adoption metadata. */
  cgroupUnit?: string | null
  launchSocketPath?: string
  launchTokenPath?: string
  processCeiling?: PtyProcessCeilingState
}

export type DaemonProcessHandle = {
  mode?: 'degraded-new-pty-fallback'
  /** Fresh terminals stay off this daemon until a new incarnation replaces it. */
  quarantine?: 'host-image-severed'
  /** Only a fresh child can inherit the launching desktop's elevated token. */
  launchNonce?: string
  /** Observed daemon identity for diagnostics/dedupe; does not confer launch ownership. */
  observedIdentity?: DaemonEndpointIdentity
  adopted?: true
  /** The process is ours, but a live handover brought work from another generation. */
  inheritedSessions?: true
  releaseAdoptionLease?: () => void
  shutdown(): Promise<void>
}

/** Which daemon start moved, and to which address; several may be aside at once. */
export type AsideChatDaemon = { protocolVersion: number; launchNonce: string }

export type NotMovedAsideReason = 'no_launch_slot' | 'no_free_address' | 'not_moved'

type LiveHandoverAttemptResult =
  | { status: 'handed-over'; handle: DaemonProcessHandle }
  | { status: 'incumbent-exited' }
  /** It keeps its chats at another address; the current one is free for a fresh daemon. */
  | { status: 'moved-aside'; aside: AsideChatDaemon }
  | { status: 'declined' }

export type SameProtocolHandoverAttemptFn = (options?: {
  incumbentIdentity?: DaemonEndpointIdentity
  incumbentPid?: number
  incumbentClient?: DaemonClient
  onIncumbentRetiring?: () => void
}) => Promise<LiveHandoverAttemptResult>

export type OnIncumbentReplacedDetails = {
  /** Target is proven absent (ESRCH, recycled PID) or stayed unverifiable past the dead-endpoint grace; release its guard without retiring crash telemetry. */
  confirmedAbsentOnly?: boolean
  /** False when retirement was acknowledged before process exit was verified; suppresses telemetry while keeping the launch guard. */
  provenStopped?: boolean
  /** Preflight observed a still-live/unproven incumbent that could not be confirmed stopped; retain as launch guard only. */
  unprovenLiveOwner?: boolean
}

export type OnIncumbentReplacedCallback = (
  identity: DaemonPidOwner | null,
  details?: OnIncumbentReplacedDetails
) => void

export type DaemonEnsureRunningOptions = {
  /** Intentional replacement cause forwarded directly to the launcher without global state. */
  replaceReason?: DaemonReplaceReason
  /** Clear any cached handle only after respawn throttle admission succeeds. */
  clearHandleOnAdmit?: boolean
  /** Notified when preflight stops an incumbent (identity) or attributes self-retirement (null). */
  onIncumbentReplaced?: OnIncumbentReplacedCallback
  /** Known live owner used strictly as a launch guard if pidPath vanished or tore (never as signal authorization). */
  knownOwner?: DaemonPidOwner | null
  /** Live guard getter rechecked after async preflight probes and right before spawning a child. */
  getKnownOwner?: () => DaemonPidOwner | null
  /** True when manual restart cleanup already verified exact exit of restartOwner. */
  restartOwnerStopped?: boolean
}

type DaemonLaunchOptions = Omit<DaemonEnsureRunningOptions, 'clearHandleOnAdmit'> & {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  signal?: AbortSignal
  /** null permits discovery only. Ordinary startup has no restart approval. */
  restartOwner?: DaemonEndpointIdentity | null
  isRestartCanceled?: () => boolean
}

export type DaemonLauncher = (options: DaemonLaunchOptions) => Promise<DaemonProcessHandle>

export type DaemonSpawnerOptions = {
  runtimeDir: string
  launcher: DaemonLauncher
  respawnThrottle?: DaemonRespawnThrottle
  /** Retain the launch policy across restarts that reuse this spawner. */
  staleDaemonRecycleVersion?: string | null
}

export type DaemonLaunchPolicy = {
  beforeDaemonSpawn?: () => Promise<void>
  onMacDaemonProgress?: (stage: string) => void
  isRestartInFlight?: () => boolean
  macosLoginSessionWatch?: boolean
  startupTimeoutMs?: number
  spawnAdmission?: 'observe' | 'enforce'
  disableRustDaemon?: boolean
  macLaunchdLabelSuffix?: string
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
  /** Keep a silent daemon that may still run work; only where the user can confirm a Restart. */
  preserveUnresponsiveWork?: boolean
}

export type IdleDaemonCleanupOutcome = 'retired' | 'busy' | 'replaced' | 'retiring-timeout'

export type OrphanedDaemonCleanupResult = {
  /** Reports shutdown or confirmed stale-process termination. */
  cleaned: boolean
  /** Number of live PTY sessions killed during cleanup (surfaced to the user). */
  killedCount: number
  /** Live chat relays the stop ended (v63+ daemons); kept apart so PTY counts read as before. */
  killedRelayCount?: number
  /** Distinguishes acknowledged retirement timeouts from busy daemons during idle-only cleanup. */
  idleOutcome?: IdleDaemonCleanupOutcome
}

export type CleanupDaemonForProtocolOptions = {
  isCanceled?: () => boolean
  /** Only a manual restart of this app's own authenticated launch can recover a hung hello. */
  ownedLaunchNonce?: string
  /** Throws `SilentDaemonAnsweredError` before ending anything if the daemon answers. */
  onlyIfSilent?: boolean
  waitForProcessExit?: boolean
  /** True when the caller already recorded exact process-exit proof for expectedOwner (survives exit-log consumption + PID reuse). */
  targetConfirmedExited?: boolean
  onShutdownRequested?: () => void
  /** Atomically retire via `shutdownIfIdle`; never kill live sessions or fall back to PID kill. */
  idleOnly?: boolean
  /** Reuse an already-connected adoption client so disconnecting it does not race idle self-retirement. */
  existingClient?: DaemonClient
  /** Leave a reused adoption client connected when shutdownIfIdle declines (busy) so handover/preservation has no zero-client gap. */
  keepClientOnBusy?: boolean
  /** Known incumbent PID used to verify process exit before treating an unconfirmed dead socket as retired. */
  observedPid?: number
  /** Override idle-retire process exit wait (testing). */
  idleRetireWaitMs?: number
  /** Invoked immediately when non-idle `shutdown` RPC resolves cleanly before exit waits finish. */
  onShutdownAcknowledged?: () => void
  /** Invoked once deliberate retirement is proven (shutdownIfIdle accepted, shutdown acknowledged/cleanly exited, or stale-kill signal confirmed). */
  onShutdownAccepted?: () => void
  /** Invoked once the target daemon is verified exited/stopped (for one-time local PTY/relay teardown). */
  onTargetStopped?: (info?: { killedRelayCount?: number }) => void
  /** Invoked whenever cleanup observes a different live daemon owning the endpoint or PID record. */
  onLiveOwnerObserved?: (owner: DaemonPidOwner) => void
}

export type ReplacementPreflightOptions = {
  runtimeDir: string
  socketPath: string
  tokenPath: string
  entryPath: string
  /** Absolute deadline for the whole adopt-or-replace decision; see DAEMON_RECOVERY_BUDGET_MS. */
  recoveryDeadlineMs: number
  attributedReason: DaemonReplaceReason | null
  initialOwner: DaemonPidOwner | null
  knownOwner?: DaemonPidOwner | null
  getKnownOwner?: () => DaemonPidOwner | null
  restartOwner?: DaemonEndpointIdentity | null
  restartOwnerStopped?: boolean
  isRestartCanceled?: () => boolean
  isRestartInFlight?: () => boolean
  preserveUnresponsiveWork?: boolean
  adoptionIdentity: DaemonEndpointIdentity | null
  releaseAdoptionClient: () => void
  takeAdoptionClient: () => DaemonClient | null
  preserveDaemon: (
    mode?: 'degraded-new-pty-fallback',
    connectedClient?: DaemonClient
  ) => Promise<DaemonProcessHandle>
  tryLiveHandover?: SameProtocolHandoverAttemptFn
  /** Null when this launch cannot tell; a running daemon on the other runtime is replaced. */
  wantedRuntime?: () => Promise<DaemonRuntime | null>
  launchNonce: string
  signal?: AbortSignal
  onIncumbentReplaced?: OnIncumbentReplacedCallback
}
