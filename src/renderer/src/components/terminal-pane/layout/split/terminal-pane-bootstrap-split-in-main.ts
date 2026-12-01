import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { TerminalPaneIssueCommandSplit } from '../../mounting/terminal-pane-lifecycle-types'
import { splitPaneFirstSize, splitPaneInMain } from './terminal-pane-split-in-main'
import { runTerminalPaneBootstrapSplits } from '../../mounting/terminal-pane-mount-bootstrap'
import type { PtyConnectionDeps } from '../../pty-connection/pty-connection-deps'

/** Main writes/starts startup splits and frames draw them; paired tabs retain window-side splitting. */
export function runBootstrapSplitInMain(args: {
  manager: PaneManager
  worktreeId: string
  tabId: string
  ptyDeps: PtyConnectionDeps
  issueCommandSplit: TerminalPaneIssueCommandSplit | null | undefined
  isActive: boolean
  suppressFocus?: boolean
}): void {
  const { manager, issueCommandSplit } = args
  const targetPane = manager.getActivePane() ?? manager.getPanes()[0]
  const asToday = (): void =>
    runTerminalPaneBootstrapSplits({
      manager: args.manager,
      ptyDeps: args.ptyDeps,
      issueCommandSplit,
      isActive: args.isActive,
      suppressFocus: args.suppressFocus
    })
  if (!issueCommandSplit || !targetPane) {
    return
  }
  const sentToMain = splitPaneInMain(
    {
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      sourceLeafId: targetPane.leafId,
      direction: 'vertical',
      initialSize: splitPaneFirstSize(targetPane.terminal, 'vertical'),
      keepSourceFocused: true,
      command: issueCommandSplit.command,
      ...(issueCommandSplit.env ? { env: issueCommandSplit.env } : {})
    },
    asToday
  )
  if (!sentToMain) {
    asToday()
  }
}
