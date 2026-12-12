import type { DaemonFileLog } from '../observability/daemon-file-log'
import type { TerminalHostOptions } from '../terminal-host/terminal-host-options'
import type { TerminalSpawnAdmissionMode } from '../admission/terminal-spawn-admission-mode'
import type { HostTerminalPolicy } from '../admission/host-terminal-policy'

export type DaemonServerOptions = {
  socketPath: string
  tokenPath: string
  pidPath?: string
  launchNonce?: string
  startedAtMs?: number
  publishEndpointOwnership?: (targetPidPath?: string) => void
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
  providerSpawn?: boolean
  protocolVersion?: number
  onIdleShutdown?: () => void
  onRpcShutdown?: () => void
  onShutdownRequested?: () => void
  onParkWithoutExit?: () => void
  initialAdoptionTestConfig?: {
    timeoutMs: number
    clock: {
      setTimeout(callback: () => void, delayMs: number): unknown
      clearTimeout(handle: unknown): void
      now(): number
    }
  }
  ptySpawnHealthCheck?: () => Promise<void>
  preparePtySpawn?: () => Promise<void>
  onPtySessionExit?: (sessionId: string) => void
  onAuthenticatedClientPair?: () => void
  /** 0 disables; otherwise idle sessions with no attached clients are fenced-killed after this long. */
  idleSessionRetentionMs?: number
  log?: DaemonFileLog
  /** Headless hosts enforce; desktop only observes until the client handles deferral. */
  spawnAdmission?: TerminalSpawnAdmissionMode
  /** Crash-recovery state for automatic restores. */
  automaticWorkMarkerPath?: string
  /** Shared terminal counts for the host-wide cap. */
  hostTerminalLedgerDir?: string
  terminalLimitPolicy?: HostTerminalPolicy
  spawnSubprocess: TerminalHostOptions['spawnSubprocess']
}
