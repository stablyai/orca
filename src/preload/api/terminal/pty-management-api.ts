import type { DaemonRestartResult } from '#shared/terminal/daemon/daemon-restart-result'
import type { DaemonPtyCwdClass } from '#shared/telemetry/daemon-adoption-telemetry'
import type { DaemonAsyncIoStatus } from '#shared/terminal/daemon/daemon-async-io-health'

// Mirrors DaemonSessionInfo; preload cannot import main-only daemon protocol types.
export type PtyManagementSession = {
  sessionId: string
  incarnationId?: string
  state: 'created' | 'spawning' | 'running' | 'exiting' | 'exited'
  shellState: 'pending' | 'ready' | 'timed_out' | 'unsupported'
  isAlive: boolean
  pid: number | null
  cwd: string | null
  cols: number
  rows: number
  createdAt: number
  protocolVersion: number
}

/** The exact terminal the user confirmed; a reused id on another host does not match it. */
export type PtyManagementConfirmedSession = Pick<
  PtyManagementSession,
  'sessionId' | 'protocolVersion' | 'incarnationId'
>

/** A previous app version's terminal host, kept running for its live terminals. */
export type PtyManagementOlderHost = {
  protocolVersion: number
  /** Host uptime at listing time; null for hosts that predate reporting it. */
  uptimeMs: number | null
}

// severed: macOS privacy grants stop applying to daemon terminals until daemon restart.
export type PtyManagementMacTccAttributionHealth = 'intact' | 'severed' | 'unknown'

export type PtyManagementDaemonCwdClass = DaemonPtyCwdClass

// Access a fresh daemon would get: allowed needs restart; denied needs renewed Orca permission.
export type PtyManagementFreshDaemonAccess = 'allowed' | 'denied' | 'unknown'

// The daemon cannot read a folder Orca can.
export type PtyManagementFolderAccessMismatch = {
  /** Opaque per-daemon digest used to latch the notice, never a path. */
  daemonScope: string
  cwdClass: PtyManagementDaemonCwdClass
  freshDaemonAccess: PtyManagementFreshDaemonAccess
}

// Mirrors DaemonFolderAccessResetResult; probed carries the post-reset mismatch verdict.
export type PtyManagementFolderAccessResetResult =
  | { outcome: 'unsupported' }
  | { outcome: 'reset_failed' }
  | { outcome: 'probed'; mismatch: PtyManagementFolderAccessMismatch | null }

// Mirrors SeveredDaemonStatus: a live Linux AppImage daemon whose program files are gone.
export type PtyManagementSeveredDaemon = {
  pid: number
  linuxStartTicks: string
  bootId: string
  liveSessionCount: number | null
}

export type PtyManagementSeveredDaemonRestartResult =
  | { status: 'restarted'; killedCount: number }
  | { status: 'refused'; reason: 'not-severed' | 'replaced' | 'unverifiable' }

export type PtyManagementApi = {
  asyncIoHealth: () => Promise<DaemonAsyncIoStatus>
  // degraded: new PTYs fall back to local spawning without daemon persistence.
  listSessions: () => Promise<{
    sessions: PtyManagementSession[]
    degraded: boolean
    olderHosts: PtyManagementOlderHost[]
    /** A terminal host did not answer, so its sessions are missing here. */
    listingIncomplete?: boolean
  }>
  /** New terminals run inside Orca and end with it; false while the severed-daemon warning says so. */
  unkeptTerminals: () => Promise<{ unkept: boolean }>
  /** A nonce for `restart` when the terminal service is known not to answer; null otherwise. */
  confirmSilentRestart: () => Promise<string | null>
  killAll: () => Promise<{
    killedCount: number
    remainingCount: number
    killedSessionIds?: string[]
    /** Some sessions could not be listed, so the counts may miss some. */
    listingIncomplete?: boolean
  }>
  killOne: (session: PtyManagementConfirmedSession) => Promise<{ success: boolean }>
  killOlderHostSessions: (args: {
    sessions: PtyManagementConfirmedSession[]
  }) => Promise<{ killedCount: number; remainingCount: number; listingIncomplete?: boolean }>
  restart: (confirmedNonce?: string) => Promise<DaemonRestartResult>
  macTccAttribution: () => Promise<{
    health: PtyManagementMacTccAttributionHealth
    folderAccessMismatch: PtyManagementFolderAccessMismatch | null
  }>
  resetFolderAccess: () => Promise<PtyManagementFolderAccessResetResult>
  severedDaemon: () => Promise<{ severed: PtyManagementSeveredDaemon | null }>
  restartSeveredDaemon: (
    expected: Pick<PtyManagementSeveredDaemon, 'pid' | 'linuxStartTicks' | 'bootId'>
  ) => Promise<PtyManagementSeveredDaemonRestartResult>
}
