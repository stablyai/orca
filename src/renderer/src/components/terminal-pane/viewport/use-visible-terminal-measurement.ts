import { useLayoutEffect } from 'react'
import { isTerminalZeroDimensionsDiagnostic } from '../../../../../shared/terminal/viewport/terminal-zero-dimensions-diagnostic'
import { mapPaneTerminalErrors } from '../errors/terminal-error-accumulation'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useVisibleTerminalMeasurement({
  tabSurface,
  errors,
  launch
}: Pick<TerminalPaneGroups, 'tabSurface' | 'errors' | 'launch'>) {
  const { isVisible } = tabSurface
  const { setTerminalError, setTerminalErrorsByPaneId } = errors
  const { setShouldMeasureHiddenStartup, shouldMeasureHiddenStartup } = launch
  useLayoutEffect(() => {
    if (isVisible && shouldMeasureHiddenStartup) {
      setShouldMeasureHiddenStartup(false)
    }
    if (isVisible) {
      setTerminalError((previous) =>
        previous && isTerminalZeroDimensionsDiagnostic(previous) ? null : previous
      )
      setTerminalErrorsByPaneId((current) =>
        mapPaneTerminalErrors(current, (message) =>
          isTerminalZeroDimensionsDiagnostic(message) ? null : message
        )
      )
    }
  }, [
    isVisible,
    shouldMeasureHiddenStartup,
    setShouldMeasureHiddenStartup,
    setTerminalError,
    setTerminalErrorsByPaneId
  ])
}
