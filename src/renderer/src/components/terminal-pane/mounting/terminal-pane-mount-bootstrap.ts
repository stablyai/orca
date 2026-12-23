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
  ptyDeps: Pick<PtyConnectionDeps, 'startup'>
  issueCommandSplit: TerminalPaneIssueCommandSplit | null | undefined
  isActive: boolean
}): void {
  const { manager, ptyDeps, issueCommandSplit, isActive } = args
  const targetPane = manager.getActivePane() ?? manager.getPanes()[0]
  if (!issueCommandSplit || !targetPane) {
    return
  }
  splitPaneWithOneShotStartup(
    ptyDeps,
    { command: issueCommandSplit.command, env: issueCommandSplit.env },
    () => manager.splitPane(targetPane.id, 'vertical', { activate: isActive })
  )
  manager.setActivePane(targetPane.id, { focus: isActive })
}
