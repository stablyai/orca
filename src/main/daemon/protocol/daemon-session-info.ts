import type { CodexSessionHandoverIdentity } from './daemon-codex-handover'
import type { AgentSessionOwnerBinding } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { SessionState, ShellReadyState } from './daemon-rpc-contract'
import type { WslGuestRoot } from '../../../shared/shell/wsl/wsl-guest-root-marker'

export type SessionInfo = {
  foregroundProcess?: string
  sessionId: string
  incarnationId?: string
  state: SessionState
  shellState: ShellReadyState
  isAlive: boolean
  terminalHandle?: string
  /** ORCA_PANE_KEY the PTY was spawned with; absent from daemons that predate it. */
  paneKey?: string
  wslDistro?: string | null
  /** Seen once in a WSL session's launch output; volatile metadata of this incarnation. */
  wslGuestRoot?: WslGuestRoot
  pid: number | null
  cwd: string | null
  cols: number
  rows: number
  createdAt: number
  emulatorState?: 'resident' | 'suspended'
  suspendedBytes?: number
  agentSessionOwners?: AgentSessionOwnerBinding[]
  codexSessionIdentity?: CodexSessionHandoverIdentity
}

/** Router/adapter metadata for legacy-session labels; never transmitted on the daemon wire. */
export type DaemonSessionInfo = SessionInfo & {
  protocolVersion: number
}
