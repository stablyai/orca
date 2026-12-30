import type { ManagedShellLifecycleHandoverState } from '../../managed-shell-lifecycle'
import type { SubprocessHandle } from './session-subprocess-handle'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { PtyStartupIngressIntent } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-intent'
import type { PtyOwnerBackend } from '../../../shared/terminal/pty/lifecycle/pty-owner-backend'
import type { WslGuestRoot } from '../../../shared/shell/wsl/wsl-guest-root-marker'
import type { OutputPlaneHandoverHydration } from './session-handover-state'

export type SessionOptions = {
  sessionId: string
  /** Preserved across live daemon handover so attached clients match the same incarnation. */
  incarnationId?: string
  handoverShellLifecycle?: ManagedShellLifecycleHandoverState
  /** Pre-populated VT checkpoint and output sequence for live daemon handover hydration. */
  handoverOutput?: OutputPlaneHandoverHydration
  /** The shell outlived another daemon, so it may have sent OSC 133 marks this session never saw. */
  shellMarkHistoryUnknown?: true
  cols: number
  rows: number
  terminalHandle?: string
  launchAgent?: TuiAgent
  subprocess: SubprocessHandle
  shellReadySupported: boolean
  shellReadyTimeoutMs?: number
  /** Use the daemon file log: detached stdio is ignored. */
  reportReadinessEvent?: (event: string, details: Record<string, unknown>) => void
  historySeedChunks?: readonly string[]
  historySeedAfterContent?: true
  scrollback?: number
  wslDistro?: string
  uncHost?: string | null
  /** Called once if the WSL bootstrap names its guest root shell in the launch output. */
  onWslGuestRoot?: (root: WslGuestRoot) => void
  // Let the host reap exited sessions and their scrollback emulators.
  onExit?: (code: number) => void
  startupIngress?: PtyStartupIngressIntent
  ownerBackend?: PtyOwnerBackend
}
