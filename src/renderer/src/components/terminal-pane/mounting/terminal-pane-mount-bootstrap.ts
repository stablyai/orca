import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyConnectionDeps } from '../pty-connection/pty-connection-deps'
import type { TerminalPaneIssueCommandSplit } from './terminal-pane-lifecycle-types'
import { splitPaneWithOneShotStartup } from '../layout/split/pane-split-startup'

export type BootstrapSplitManager = Pick<
  PaneManager,
  'getActivePane' | 'getPanes' | 'setActivePane' | 'splitPane'
>

export function runTerminalPaneBootstrapSplits(args: {
  manager: BootstrapSplitManager
  ptyDeps: PtyConnectionDeps
  issueCommandSplit: TerminalPaneIssueCommandSplit | null | undefined
  isActive: boolean
  suppressFocus?: boolean
}): void {
  const { manager, ptyDeps, issueCommandSplit, isActive, suppressFocus } = args
  const targetPane = manager.getActivePane() ?? manager.getPanes()[0]
  if (!issueCommandSplit || !targetPane) {
    return
  }
  splitPaneWithOneShotStartup(
    ptyDeps,
    { command: issueCommandSplit.command, env: issueCommandSplit.env },
    () =>
      suppressFocus
        ? manager.splitPane(targetPane.id, 'vertical', { activate: false })
        : manager.splitPane(targetPane.id, 'vertical')
  )
  manager.setActivePane(targetPane.id, { focus: isActive && !suppressFocus })
}
