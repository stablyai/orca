import { useTerminalLinkActionDismissal } from '../links/use-terminal-link-action-dismissal'
import { useHostTerminalLayoutReconciliation } from '../layout/reconciliation/use-host-terminal-layout-reconciliation'
import { useTerminalPaneActivityIsolation } from '../layout/isolation/use-terminal-pane-activity-isolation'
import { useRef } from 'react'
import { useTerminalPaneProcessExitActions } from './use-terminal-pane-process-exit-actions'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneReconciliation(
  groups: Pick<
    TerminalPaneGroups,
    | 'tabSurface'
    | 'paneHost'
    | 'expansion'
    | 'linkAction'
    | 'chatOwner'
    | 'errors'
    | 'paneProcess'
    | 'ptyCallbacks'
    | 'savedTab'
    | 'storeActions'
    | 'launch'
    | 'bannerActions'
    | 'startupActions'
    | 'persistence'
    | 'ptyBindings'
    | 'expandActions'
    | 'closeActions'
    | 'mount'
  >
) {
  // Retain the last host layout to prove leaf retirement, which may wait for PTY exit.
  const hostLayoutLeafIdsRef = useRef<ReadonlySet<string>>(new Set())

  useTerminalLinkActionDismissal(groups)
  useHostTerminalLayoutReconciliation({ ...groups, hostLayoutLeafIdsRef })
  useTerminalPaneActivityIsolation(groups)

  return useTerminalPaneProcessExitActions(groups)
}
