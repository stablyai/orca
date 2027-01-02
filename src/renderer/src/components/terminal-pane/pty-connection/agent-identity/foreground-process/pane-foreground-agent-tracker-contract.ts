import type { RecognizedAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import type { TerminalProcessInspection as RuntimeTerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'

export type ForegroundReadReason = 'command' | 'visible-pty' | 'command-finished'

export type PaneForegroundAgentTrackerDeps = {
  getPtyId: () => string | null
  /** Local reads only: remote RPC cost and replayed OSC streams must not produce process evidence. */
  isTrackablePtyId: (ptyId: string) => boolean
  readForegroundProcess: (
    ptyId: string,
    options?: { expectedIncarnationId?: string }
  ) => Promise<string | null | RuntimeTerminalProcessInspection>
  /** Fresh, provider-owned evidence used only when input routing may change. */
  confirmForegroundProcess: (
    ptyId: string,
    options?: { expectedIncarnationId?: string }
  ) => Promise<string | null | RuntimeTerminalProcessInspection>
  /** Remote authorities must provide fenced evidence; local panes retain the string path. */
  isRemotePtyId: (ptyId: string) => boolean
  getExpectedIncarnationId: () => string | null
  publish: (entry: PaneForegroundAgentEntry) => void
  /** The entry currently published for this pane, whoever wrote it. */
  getPublishedEntry: () => PaneForegroundAgentEntry | undefined
  /** A local read recognized an agent; lets the pane's process monitor watch for its exit. */
  onAgentProcessRead: (process: RecognizedAgentProcess) => void
  /** Any fenced foreground process observation (shell, editor, pager, or agent). */
  onForegroundProcessObserved: (processName: string | null) => void
  /** Launch/hook identity requires confirmation of 133;D even before any command-start read found the agent. */
  hasKnownAgentIdentity: () => boolean
  /** The launch, hook or published agent when known without a foreground process read. */
  getKnownAgentIdentity?: () => TerminalAgent | undefined
  /** True when a recognized agent needs fresh confirmation to authorize CSI-u input routing. */
  needsRoutingConfirmationForAgent: (agent: TerminalAgent) => boolean
  /** Confirmed shell return lets callers clear an agent title the shell will not repaint. */
  onConfirmedShellForeground: (reason: 'visible-pty' | 'command-finished' | 'process-exit') => void
  onCommandFinishedUnavailable: () => void
  onVisibleForegroundSettled: (outcome: 'agent' | 'shell' | 'inconclusive') => void
}

export type PaneForegroundAgentTracker = {
  /** True while any read is scheduled or running, whatever its authority. */
  hasReadInFlight: () => boolean
  onVisiblePtyBound: (expectsAgent?: boolean) => boolean
  onCommandStarted: (expectedAgent?: TerminalAgent | null) => void
  onAgentStartupObserved: () => void
  /** True when pane identity must remain visible until an async shell confirmation. */
  onCommandFinished: () => boolean
  /** The process monitor confirmed this agent exited (no agent, no children, settled). */
  onProcessExitConfirmed: (process: RecognizedAgentProcess) => void
  dispose: () => void
}
