import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { ShellReadyState } from './daemon-rpc-contract'
import type { TerminalSnapshot } from './terminal-snapshot'
import type { DaemonLaunchNote } from './daemon-launch-note-protocol'
import type { AgentSessionClaimedSpawnResult } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { HostTerminalUsage } from '../../../shared/terminal/runtime-policy/terminal-limit-policy'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'

export const kiloStatusOwnerTokens = new WeakMap<SubprocessHandle, string>()

export type DaemonCreateOrAttachResult = {
  isNew: boolean
  snapshot: TerminalSnapshot | null
  pid: number | null
  shellState: ShellReadyState
  historySeeded?: boolean
  historySeedShellPosition?: string
  launchAgent?: TuiAgent
  kiloStatusLaunchToken?: string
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
}

export function getDaemonSessionResultMetadata(session: {
  launchAgent: TuiAgent | null
  launchNote: { current: DaemonLaunchNote | null }
  historySeeded: boolean | undefined
  historySeedShellPosition?: string | undefined
  wslDistro: string | null
  kiloStatusLaunchToken?: string
}): {
  launchAgent?: TuiAgent
  launchNote: DaemonLaunchNote | null
  historySeeded?: boolean
  historySeedShellPosition?: string
  wslDistro: string | null
  kiloStatusLaunchToken?: string
} {
  return {
    ...(session.launchAgent ? { launchAgent: session.launchAgent } : {}),
    ...(session.kiloStatusLaunchToken
      ? { kiloStatusLaunchToken: session.kiloStatusLaunchToken }
      : {}),
    launchNote: session.launchNote.current,
    ...(session.historySeeded !== undefined ? { historySeeded: session.historySeeded } : {}),
    ...(session.historySeedShellPosition
      ? { historySeedShellPosition: session.historySeedShellPosition }
      : {}),
    // Null identifies native sessions; only older daemons omit the field.
    wslDistro: session.wslDistro
  }
}

/** Only launch owners that understand this offer promote it into Kilo's config. */
export function acceptKiloStatusLaunch(
  env: Record<string, string>,
  offered: string | undefined
): void {
  delete env.ORCA_KILO_STATUS_CONFIG
  delete env.ORCA_KILO_STATUS
  if (offered && env.ORCA_AGENT_LAUNCH_TOKEN && env.ORCA_PANE_KEY) {
    env.KILO_CONFIG_CONTENT = offered
    env.ORCA_KILO_STATUS = env.ORCA_AGENT_LAUNCH_TOKEN
  }
}
