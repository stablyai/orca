import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { TitleDisplayClear } from '../../workspaces/process-listing/runtime-worktree-status-projection'

export type RuntimeTerminalAgentPresenceDependencies = {
  /** A structured agent session of this runtime; it has no pane, so no PTY probe can see it. */
  isLiveStructuredAgent?(handle: string): boolean
  getLivePty(handle: string): RuntimePtyWorktreeRecord | null
  getLiveLeaf(handle: string): RuntimeLeafRecord
  getPrimaryLeaf(ptyId: string): RuntimeLeafRecord | null
  getTrackedPty(ptyId: string): RuntimePtyWorktreeRecord | null
  getTabTitle(tabId: string): string | null
  getForegroundProcess(ptyId: string): Promise<string | null> | null
  confirmForegroundProcess(ptyId: string): Promise<string | null> | null
  inspectProcess?(
    ptyId: string
  ): Promise<
    Pick<TerminalProcessInspection, 'foregroundProcess' | 'verifiedForegroundAgent'>
  > | null
  shellProvenInFront(ptyId: string): Promise<boolean>
  /** The stale-working timer's display-only clear of the PTY's own title, if one stands. */
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
}

export type RuntimeTerminalAgentPresenceOptions = {
  retryForegroundWrappers?: boolean
  /** Foreground identity the caller already confirmed; skips the provider's cached read. */
  foregroundProcess?: string | null
  /** Host-verified foreground agent identity from a prior process inspection, when available. */
  verifiedForegroundAgent?: TerminalAgent | null
  /** Reports the live agent observed during this presence check without an extra foreground read. */
  onObservedAgent?: (agent: TerminalAgent) => void
}
