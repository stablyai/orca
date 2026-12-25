import { useState } from 'react'
import { useAppStore } from '../../../store/index'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalStartupMeasurementState({
  tabSurface
}: Pick<TerminalPaneGroups, 'tabSurface'>) {
  const { isVisible, measureWhileHidden, tabId } = tabSurface
  const [startup] = useState(() => useAppStore.getState().pendingStartupByTabId[tabId])
  const [shouldMeasureHiddenStartupState, setShouldMeasureHiddenStartup] = useState(
    () => startup !== undefined && !isVisible
  )
  const shouldMeasureHiddenStartup =
    shouldMeasureHiddenStartupState || (measureWhileHidden === true && !isVisible)
  return { startup, shouldMeasureHiddenStartup, setShouldMeasureHiddenStartup }
}
