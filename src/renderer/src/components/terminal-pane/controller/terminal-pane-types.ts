import type { SchedulePanePrewarm } from '@/lib/pane-manager/terminal-rendering/pane-webgl-prewarm'
import type { TerminalPrewarmStage } from '../../terminal/worktree-prewarm/terminal-worktree-prewarm'
import type { TerminalTabCloseIntent } from '../../terminal/tab-lifecycle/terminal-tab-close-intent'

export type HiddenTerminalPrewarm = Exclude<TerminalPrewarmStage, 'mount'>

export type TerminalPaneProps = {
  tabId: string
  worktreeId: string
  cwd?: string
  /** `cwd` is the workspace default, so main may use `orca.yaml` `worktree.startDir`. */
  useWorkspaceDefaultCwd?: boolean
  isActive: boolean
  isVisible?: boolean
  isWorktreeActive?: boolean
  /** Lay out while hidden (like a hidden startup) so a likely reveal skips first fit and style. */
  measureWhileHidden?: boolean
  /** Keep WebGL attached in the laid-out hidden host so a likely reveal skips context and atlas setup. */
  warmRendererWhileHidden?: SchedulePanePrewarm
  // Activity portals can isolate one split without changing expanded state or persistence.
  isolatedPaneKey?: string | null
  // Why: one-off command terminals keep split shortcuts but hide the prominent header button.
  showSplitButton?: boolean
  onPtyExit: (ptyId: string, exitCode?: number) => void
  /** Closing the tab's last pane closes the tab; the caller names who asked. */
  onCloseTab: (reason: TerminalTabCloseIntent) => void
}
