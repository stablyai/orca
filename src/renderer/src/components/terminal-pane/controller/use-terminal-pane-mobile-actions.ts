import { useMobileTerminalFitActions } from '../viewport/use-mobile-terminal-fit-actions'
import { useTerminalPrimarySelectionActions } from '../input/selection/use-terminal-primary-selection-actions'
import { useTerminalPaneHeaderActions } from '../titles/use-terminal-pane-header-actions'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneMobileActions(
  groups: Pick<
    TerminalPaneGroups,
    'tabSurface' | 'paneHost' | 'expansion' | 'errors' | 'config' | 'preferences' | 'expandActions'
  >
) {
  const { restorePaneTerminalFit, restoreAllTerminalFits } = useMobileTerminalFitActions(groups)
  const { handlePrimarySelectionMiddleMouseDown, handlePrimarySelectionAuxClick } =
    useTerminalPrimarySelectionActions(groups)
  const { activatePaneTitleInteraction, splitTerminalPaneFromHeader, beginPaneDragFromHeader } =
    useTerminalPaneHeaderActions(groups)

  return {
    restorePaneTerminalFit,
    restoreAllTerminalFits,
    handlePrimarySelectionMiddleMouseDown,
    handlePrimarySelectionAuxClick,
    activatePaneTitleInteraction,
    splitTerminalPaneFromHeader,
    beginPaneDragFromHeader
  }
}
