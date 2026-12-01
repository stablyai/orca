import { useCallback } from 'react'
import { useAppStore } from '@/store/index'
import {
  resolveBrowserAnnotateStartTool,
  type BrowserAnnotateStartTool
} from '../../../../../../shared/browser/element-grab/browser-annotate-start-tool'

/** The tool a toolbar Annotate click starts, and the recorder for the 'last-used' choice. */
export function useBrowserAnnotateStartTool(): {
  startTool: BrowserAnnotateStartTool
  rememberTool: (tool: BrowserAnnotateStartTool) => void
} {
  const startTool = useAppStore((s) => resolveBrowserAnnotateStartTool(s.settings))
  const rememberTool = useCallback((tool: BrowserAnnotateStartTool): void => {
    const { settings, updateSettings } = useAppStore.getState()
    // Only 'last-used' reads it, so other choices skip the settings write.
    if (
      settings?.browserAnnotateButtonStartTool === 'last-used' &&
      settings.browserAnnotateLastUsedTool !== tool
    ) {
      void updateSettings({ browserAnnotateLastUsedTool: tool })
    }
  }, [])
  return { startTool, rememberTool }
}

/** Wraps a palette tool switch so its picks feed the Last used choice. */
export function useRememberedToolSelect(
  selectTool: ((tool: BrowserAnnotateStartTool) => void) | undefined
): (tool: BrowserAnnotateStartTool) => void {
  const { rememberTool } = useBrowserAnnotateStartTool()
  return useCallback(
    (tool: BrowserAnnotateStartTool): void => {
      rememberTool(tool)
      selectTool?.(tool)
    },
    [rememberTool, selectTool]
  )
}
