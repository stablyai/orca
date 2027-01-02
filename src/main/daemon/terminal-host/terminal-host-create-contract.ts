import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { DaemonLaunchNote } from '../protocol/daemon-launch-note-protocol'
import type { StartupCommandDelivery } from '../../../shared/agent-launch/startup/codex-startup-delivery'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { ShellReadyState } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import type { PtyStartupIngressIntent } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-intent'
import type {
  AgentSessionClaimedSpawnResult,
  AgentSessionExecutionClaim,
  AgentSessionSurfaceBinding
} from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

export type CreateOrAttachOptions = {
  sessionId: string
  cols: number
  rows: number
  cell?: PtyCellSize
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  command?: string
  startupNotice?: string
  startupCommandDelivery?: StartupCommandDelivery
  userWroteCommand?: true
  launchAgent?: TuiAgent
  /** Missing ownership is not permission to create during stable-pane adoption. */
  attachOnly?: boolean
  shellOverride?: string
  terminalShellArgs?: string[]
  terminalWindowsWslDistro?: string | null
  terminalWindowsPowerShellImplementation?: 'auto' | 'powershell.exe' | 'pwsh.exe'
  shellReadySupported?: boolean
  shellReadyTimeoutMs?: number
  historySeedChunks?: readonly string[]
  historySeedAfterContent?: true
  startupIngress?: PtyStartupIngressIntent
  /** Affirmative trusted runtime launch intent for host-local storage admission; absent defaults to managed. */
  isManagedWorkspace?: boolean
  isResumeOrRestore?: boolean
  trustedRecoveryShell?: boolean
  agentSessionEnsure?: {
    claim: AgentSessionExecutionClaim
    surface: AgentSessionSurfaceBinding
  }
  streamClient: {
    onData: (data: string, rawLength?: number, transformed?: boolean, seq?: number) => void
    onExit: (code: number, incarnationId: PtyIncarnationId, cause?: TerminalExitCause) => void
    /** The child may still run, but its PTY master no longer takes input. */
    onInputClosed?: (incarnationId: PtyIncarnationId) => void
  }
  /** Resolve the adopted owner’s canonical ID before stream callbacks can emit output. */
  onSessionResolved?: (sessionId: string) => void
}

export type CreateOrAttachResult = {
  isNew: boolean
  appliedCell?: PtyCellSize
  snapshot: TerminalSnapshot | null
  pid: number | null
  shellState: ShellReadyState
  historySeeded?: boolean
  historySeedShellPosition?: string
  launchAgent?: TuiAgent
  launchNote?: DaemonLaunchNote | null
  wslDistro: string | null
  attachToken: symbol
  incarnationId: PtyIncarnationId
  agentSessionEnsure?: AgentSessionClaimedSpawnResult
  /** Fresh non-WSL spawns with an explicit cwd only; false means a proven permission denial. */
  cwdReadableByDaemon?: boolean
  /** The live child can no longer take input through its PTY master. */
  inputClosed?: true
}
