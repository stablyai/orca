import { usePaneAccountRestartStartup } from '../account-restart/use-pane-account-restart-startup'
import { usePaneProcessRestart } from '../process-exit/use-pane-process-restart'
import { useExitedPaneActions } from '../process-exit/use-exited-pane-actions'
import { useSavedPanePtyBindings } from '../layout/ownership/use-saved-pane-pty-bindings'
import { useReadyPaneAccountRestarts } from '../account-restart/use-ready-pane-account-restarts'

import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneProcessExitActions(
  groups: Pick<
    TerminalPaneGroups,
    | 'tabSurface'
    | 'paneHost'
    | 'chatOwner'
    | 'errors'
    | 'paneProcess'
    | 'ptyCallbacks'
    | 'savedTab'
    | 'storeActions'
    | 'launch'
    | 'bannerActions'
    | 'startupActions'
    | 'ptyBindings'
    | 'closeActions'
  >
) {
  const { buildAccountRestartStartup } = usePaneAccountRestartStartup(groups)
  const { handleRestartPane } = usePaneProcessRestart(groups)
  const processExitActions = useExitedPaneActions({ ...groups, handleRestartPane })
  const { panePtyLayoutBindings } = useSavedPanePtyBindings(groups)

  useReadyPaneAccountRestarts({
    ...groups,
    buildAccountRestartStartup,
    handleRestartPane,
    panePtyLayoutBindings
  })

  return processExitActions
}
