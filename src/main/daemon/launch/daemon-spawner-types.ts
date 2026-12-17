import type { DaemonPidOwner } from '../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import type { DaemonReplaceReason } from '../../../shared/telemetry/daemon-lifecycle-telemetry'
import type { PtyProcessCeilingState } from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'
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

export type DaemonLauncher = (
  socketPath: string,
  tokenPath: string,
  pidPath?: string,
  launchNonce?: string,
  signal?: AbortSignal,
  /** null permits discovery only. Ordinary startup has no restart approval. */
  restartOwner?: DaemonEndpointIdentity | null,
  isRestartCanceled?: () => boolean,
  replaceReason?: DaemonReplaceReason,
  onIncumbentReplaced?: (identity: DaemonPidOwner | null) => void
) => Promise<DaemonProcessHandle>

export type DaemonEnsureRunningOptions = {
  /** Intentional replacement cause forwarded directly to the launcher without global state. */
  replaceReason?: DaemonReplaceReason
  /** Clear any cached handle only after respawn throttle admission succeeds. */
  clearHandleOnAdmit?: boolean
  /** Notified when preflight stops an incumbent (identity) or attributes self-retirement (null). */
  onIncumbentReplaced?: (identity: DaemonPidOwner | null) => void
}

export type DaemonSpawnerOptions = {
  runtimeDir: string
  launcher: DaemonLauncher
  respawnThrottle?: DaemonRespawnThrottle
  /** Retain the launch policy across restarts that reuse this spawner. */
  staleDaemonRecycleVersion?: string | null
}

export type DaemonLaunchPolicy = {
  isRestartInFlight?: () => boolean
  macosLoginSessionWatch?: boolean
  startupTimeoutMs?: number
  spawnAdmission?: 'observe' | 'enforce'
  disableRustDaemon?: boolean
  macLaunchdLabelSuffix?: string
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
}
