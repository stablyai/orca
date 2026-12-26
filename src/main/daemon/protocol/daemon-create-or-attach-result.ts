import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { ShellReadyState } from './daemon-rpc-contract'
import type { TerminalSnapshot } from './terminal-snapshot'
import type { DaemonLaunchNote } from './daemon-launch-note-protocol'
import type { AgentSessionClaimedSpawnResult } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { HostTerminalUsage } from '../../../shared/terminal/runtime-policy/terminal-limit-policy'
import type { RustPtyHostLaunchStatus } from '../../pty/rust-pty-host/pty-backend'

export type DaemonCreateOrAttachResult = {
  isNew: boolean
  appliedCell?: PtyCellSize
  snapshot: TerminalSnapshot | null
  pid: number | null
  shellState: ShellReadyState
  historySeeded?: boolean
  historySeedShellPosition?: string
  launchAgent?: TuiAgent
  /** The launch main armed and has not retired, null for none; older daemons omit it. */
  launchNote?: DaemonLaunchNote | null
  /** Undefined only when talking to a daemon predating WSL session context. */
  wslDistro?: string | null
  agentSessionEnsure?: AgentSessionClaimedSpawnResult
  incarnationId?: PtyIncarnationId
  /** Daemon-side cwd access only; app-side TCC access is independent. Older daemons omit this field. */
  cwdReadableByDaemon?: boolean
  /** The live child can no longer take input through its PTY; older daemons omit this field. */
  inputClosed?: true
  /** A new shell recorded itself as a user of the runtime releases it names; older daemons omit this field. */
  releaseUsersRecorded?: true
  /** Terminals on this machine after a new spawn; older daemons omit this field. */
  hostTerminalUsage?: HostTerminalUsage
  /** Latest Rust PTY host launch/fallback outcome observed inside the daemon; older daemons omit this field. */
  rustPtyHostLaunch?: RustPtyHostLaunchStatus
}

export function getDaemonSessionResultMetadata(session: {
  launchAgent: TuiAgent | null
  launchNote: { current: DaemonLaunchNote | null | undefined }
  historySeeded: boolean | undefined
  historySeedShellPosition?: string | undefined
  wslDistro: string | null
}): {
  launchAgent?: TuiAgent
  launchNote?: DaemonLaunchNote | null
  historySeeded?: boolean
  historySeedShellPosition?: string
  wslDistro: string | null
} {
  return {
    ...(session.launchAgent ? { launchAgent: session.launchAgent } : {}),
    ...(session.launchNote.current !== undefined ? { launchNote: session.launchNote.current } : {}),
    ...(session.historySeeded !== undefined ? { historySeeded: session.historySeeded } : {}),
    ...(session.historySeedShellPosition
      ? { historySeedShellPosition: session.historySeedShellPosition }
      : {}),
    // Null identifies native sessions; only older daemons omit the field.
    wslDistro: session.wslDistro
  }
}
