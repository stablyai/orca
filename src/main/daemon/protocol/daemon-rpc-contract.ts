import type { NumberedInput } from '#shared/terminal/input/numbered-input'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { HostedProviderRequest } from './daemon-provider-process-protocol'
import type { ProviderRelayRequest } from './daemon-provider-relay-protocol'
import type { DaemonConnectionErrorCode } from './daemon-connection-error'
import type { ProviderRelayErrorCode } from './provider-relay-error'
import type { ToolRelayFrontRequest } from './daemon-tool-relay-front-protocol'
import type { TerminalStartFailure } from '../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type {
  AsyncIoHealthRequest,
  FullDiskAccessStatusRequest,
  PingRequest,
  PtySpawnHealthRequest,
  SystemResolverHealthRequest
} from '../health/daemon-health-requests'
import type { SpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { SessionInfo } from './daemon-session-info'
import type {
  CancelProcessInspectionRequest,
  ConfirmForegroundProcessRequest,
  ConfirmMouseTrackingStaleRequest,
  ConfirmShellForegroundRequest,
  GetForegroundProcessRequest,
  InspectProcessRequest
} from './daemon-foreground-process-protocol'

import type { StartupCommandDelivery } from '../../../shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { PtyStartupIngressIntent } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-intent'
import type {
  AgentSessionExecutionClaim,
  AgentSessionSurfaceBinding
} from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type * as HistorySeedProtocol from '../history/seed-transfer/terminal-history-seed-transfer-protocol'
import type * as PtyOwnerQueryProtocol from './daemon-pty-owner-query-protocol'
import type { DaemonHandoverRequest } from './daemon-handover-protocol'
import type { TerminalSnapshot, TerminalSnapshotReadOptions } from './terminal-snapshot'
import type { SetLaunchNoteRequest } from './daemon-launch-note-protocol'

export type SessionState = 'created' | 'spawning' | 'running' | 'exiting' | 'exited'

export type ShellReadyState = 'pending' | 'ready' | 'timed_out' | 'unsupported'

export type CreateOrAttachRequest = {
  id: string
  type: 'createOrAttach'
  payload: HistorySeedProtocol.CreateOrAttachHistorySeedPayload & {
    sessionId: string
    cols: number
    rows: number
    cell?: PtyCellSize
    cwd?: string
    env?: Record<string, string>
    envToDelete?: string[]
    command?: string
    /** Optional; an old daemon ignores it. */
    startupNotice?: string
    startupCommandDelivery?: StartupCommandDelivery
    /** Optional; an old daemon ignores it and leaves the shell's history alone. */
    userWroteCommand?: true
    launchAgent?: TuiAgent
    /** Canonical agent-command classification from main so `orca-terminal-host` enforces exact root-cwd parity. */
    isRecognizedAgentLaunch?: boolean
    /** Turns xterm's fast path on or off for all terminals of a Node daemon; optional, an old daemon ignores it. */
    xtermFastPath?: boolean
    /** Rejects an absent session instead of interpreting mount uncertainty as create permission. */
    attachOnly?: boolean
    /** Preserve the selected shell instead of defaulting to the daemon’s platform fallback. */
    shellOverride?: string
    terminalShellArgs?: string[]
    /** Orca-generated wrapper startup args for plain shells hosted by `orca-terminal-host`. */
    shellStartupArgs?: string[]
    /** Preferred WSL distro for generic `wsl.exe` launches. */
    terminalWindowsWslDistro?: string | null
    /** Preserve the selected PowerShell implementation so daemon and local spawns resolve the same executable. */
    terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
    shellReadySupported?: boolean
    shellReadyTimeoutMs?: number
    /** Server-side fence that prevents a client timeout from publishing an orphan PTY. */
    cancelAfterMs?: number
    startupIngress?: PtyStartupIngressIntent
    /** Optional; an old daemon ignores it and an old client omits it (legacy pacing). */
    spawnIntent?: SpawnIntent
    /** Affirmative trusted runtime launch intent for host-local storage admission; absent defaults to managed. */
    isManagedWorkspace?: boolean
    isResumeOrRestore?: boolean
    trustedRecoveryShell?: boolean
    agentSessionEnsure?: {
      claim: AgentSessionExecutionClaim
      surface: AgentSessionSurfaceBinding
    }
  }
}

export type CancelCreateOrAttachRequest = {
  id: string
  type: 'cancelCreateOrAttach'
  payload: { sessionId: string; requestId?: string }
}

export type WriteRequest = {
  id: string
  type: 'write'
  payload: {
    sessionId: string
    data: string
    /** Empty write: wait for focus recovery before the caller validates and sends its input. */
    claimFocus?: boolean
    numbered?: NumberedInput
  }
}

export type ResizeRequest = {
  id: string
  type: 'resize'
  payload: {
    sessionId: string
    cols: number
    rows: number
    cell?: PtyCellSize
  }
}

// Producer flow-control notifications (v19+) avoid RPC latency; a 5s failsafe releases lost client pauses.
export type PausePtyRequest = {
  id: string
  type: 'pausePty'
  payload: {
    sessionId: string
  }
}

export type ResumePtyRequest = {
  id: string
  type: 'resumePty'
  payload: {
    sessionId: string
  }
}

// Older daemons ignore this notification; the adapter’s v20 gate prevents sequence-unsafe v19 thinning.
export type SetSessionBackgroundRequest = {
  id: string
  type: 'setSessionBackground'
  payload: {
    sessionId: string
    background: boolean
  }
}

export type KillRequest = {
  id: string
  type: 'kill'
  payload: {
    sessionId: string
    immediate?: boolean
    expectedIncarnationId?: string
    requireNoAgentOwner?: boolean
    requireUnattached?: boolean
    requireIdle?: true
    idleCheckSinceMs?: number
  }
}

export type SignalRequest = {
  id: string
  type: 'signal'
  payload: {
    sessionId: string
    signal: string
  }
}

export type ListSessionsRequest = {
  id: string
  type: 'listSessions'
  /** Only these sessions are listed. Daemons from earlier builds ignore it and list every session. */
  payload?: { sessionIds?: readonly string[] }
}

export type ShutdownIfIdleRequest = {
  id: string
  type: 'shutdownIfIdle'
}

export type DetachRequest = {
  id: string
  type: 'detach'
  payload: {
    sessionId: string
  }
}

export type GetCwdRequest = {
  id: string
  type: 'getCwd'
  payload: {
    sessionId: string
  }
}

// Why resetInputModes is a type, not a clear flag: an older daemon rejects it instead of clearing.
export type TerminalBufferActionRequest = {
  id: string
  type: 'clearScrollback' | 'resetInputModes'
  payload: {
    sessionId: string
  }
}

// Viewers live above the daemon on orcad; focus loss is gated by focusLossReportSupport (v56, some
// v55), a repaint request by REPAINT_REQUEST_PROTOCOL_VERSION.
export type SessionNoticeRequest = {
  id: string
  type: 'reportFocusLost' | 'requestRepaint'
  payload: {
    sessionId: string
  }
}

export type ShutdownRequest = {
  id: string
  type: 'shutdown'
  payload: {
    killSessions: boolean
  }
}

export type GetSnapshotRequest = {
  id: string
  type: 'getSnapshot'
  payload: { sessionId: string } & TerminalSnapshotReadOptions
}

/** Its own request, so large images never delay the text. An older daemon rejects it, so none come back. */
export type GetImagesRequest = {
  id: string
  type: 'getImages'
  payload: {
    sessionId: string
    /** The snapshot the images go with; cursor images may have moved since. */
    paintedSeq?: number
  }
}

// Read applied dimensions to detect dropped or coerced fire-and-forget resizes.
export type GetSizeRequest = {
  id: string
  type: 'getSize'
  payload: {
    sessionId: string
  }
}

// Incremental checkpoint records (v13+) avoid serializing the full emulator on every checkpoint tick.
export type PendingOutputRecord =
  | { kind: 'output'; data: string }
  | { kind: 'resize'; cols: number; rows: number }
  | { kind: 'clear' }

export type TakePendingOutputRequest = {
  id: string
  type: 'takePendingOutput'
  payload: {
    sessionId: string
    /** Take the snapshot and records atomically so cold restore cannot replay snapshot-covered bytes twice. */
    includeSnapshot?: boolean
    /** Final pre-teardown checkpoints may release held parser bytes without disturbing live or warm snapshots. */
    teardownSnapshot?: boolean
    /** Ask for `overflowTail` in the reply. */
    overflowTail?: boolean
  }
}

export type PendingOutputTail = { base: TerminalSnapshot; records: PendingOutputRecord[] }

export type TakePendingOutputResult = {
  records: PendingOutputRecord[]
  /** Absent on older daemons; records stays held-only with includeSnapshot to avoid mixed-version duplicate replay. */
  drainedRecords?: PendingOutputRecord[]
  /** Persist nondecreasing batch numbers to detect lost records; empty incremental takes repeat the prior value. */
  seq: number
  /** Lost pending records require a full snapshot checkpoint. */
  overflowed: boolean
  /** The newest output of an overflow and the screen it continues from; absent on older daemons and when it does not fit the reply. */
  overflowTail?: PendingOutputTail
  /** The last take whose output cleared the scrollback, 0 for none: older saved rows must not come back. Absent on older daemons. */
  lastClearSeq?: number
  snapshot: TerminalSnapshot | null
}

export type DaemonRequest =
  | HostedProviderRequest
  | ProviderRelayRequest
  | ToolRelayFrontRequest
  | CreateOrAttachRequest
  | HistorySeedProtocol.TerminalHistorySeedTransferRequest
  | CancelCreateOrAttachRequest
  | WriteRequest
  | ResizeRequest
  | PausePtyRequest
  | ResumePtyRequest
  | SetSessionBackgroundRequest
  | KillRequest
  | SignalRequest
  | ListSessionsRequest
  | ShutdownIfIdleRequest
  | DetachRequest
  | GetCwdRequest
  | GetForegroundProcessRequest
  | InspectProcessRequest
  | CancelProcessInspectionRequest
  | ConfirmForegroundProcessRequest
  | ConfirmShellForegroundRequest
  | ConfirmMouseTrackingStaleRequest
  | TerminalBufferActionRequest
  | SessionNoticeRequest
  | ShutdownRequest
  | PingRequest
  | SystemResolverHealthRequest
  | PtySpawnHealthRequest
  | AsyncIoHealthRequest
  | FullDiskAccessStatusRequest
  | GetSnapshotRequest
  | GetImagesRequest
  | GetSizeRequest
  | TakePendingOutputRequest
  | PtyOwnerQueryProtocol.CloseStartupQueryAuthorityRequest
  | PtyOwnerQueryProtocol.SetColorQueryReplyColorsRequest
  | SetLaunchNoteRequest
  | DaemonHandoverRequest

export type RpcResponseOk<T = unknown> = {
  id: string
  ok: true
  payload: T
}

export type RpcResponseError = {
  id: string
  ok: false
  error: string
  terminalStartFailure?: TerminalStartFailure
  // Older daemons send neither code, only `error`.
  relayErrorCode?: ProviderRelayErrorCode
  connectionErrorCode?: DaemonConnectionErrorCode
}

export type RpcResponse<T = unknown> = RpcResponseOk<T> | RpcResponseError

export type GetSnapshotResult<Snapshot = TerminalSnapshot> = {
  snapshot: Snapshot | null
}

export type ListSessionsResult = {
  sessions: SessionInfo[]
  /** Daemon-owned chat agents still held, running or with output not yet collected (v63+). */
  liveRelays?: number
  /** Of those, the agents still running; only these end if the daemon stops (v63+). */
  runningRelays?: number
  /** Of liveRelays, records which cannot be reclaimed by idle retirement. */
  outstandingRelays?: number
}

/** Everything that would end if this daemon stopped: live PTYs plus live chat relays. */
export function countLiveDaemonSessions(result: ListSessionsResult): number {
  const relays = typeof result.liveRelays === 'number' ? result.liveRelays : 0
  return (
    result.sessions.filter((session) => session.isAlive).length +
    (Number.isSafeInteger(relays) && relays > 0 ? relays : 0)
  )
}

export type ShutdownIfIdleResult = {
  retiring: boolean
}

export type SystemResolverHealth = 'healthy' | 'unhealthy' | 'unknown'

export type SystemResolverHealthResult = {
  health: SystemResolverHealth
}

// Fire-and-forget request IDs: the daemon processes these without a response.
export const NOTIFY_PREFIX = 'notify_'
