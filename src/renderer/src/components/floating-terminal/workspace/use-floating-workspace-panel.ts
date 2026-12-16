import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type SetStateAction
} from 'react'
import {
  TOGGLE_FLOATING_TERMINAL_EVENT,
  requestFloatingTerminalOpenMaximized
} from '@/components/floating-terminal/workspace/floating-workspace-open-intent'
import { createFloatingWorkspaceTourInteractionSnapshot } from '@/components/floating-terminal/workspace/floating-workspace-tour-interaction-snapshot'
import { persistFloatingTerminalPanelOpen } from '../state/floating-terminal-panel-view-state'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFloatingVisibleTabCount,
  selectFloatingWorkspaceEnabled
} from '../../../store/workspaces/floating/floating-workspace-panel-selector'
import { appStoreActions } from '@/store/actions'

export type FloatingWorkspacePanelState = ReturnType<typeof useFloatingWorkspacePanel>

/** Persist floating-overlay state and return focus on close, including external toggle/disable requests. */
export function useFloatingWorkspacePanel() {
  const open = useAppStoreKey('floatingWorkspacePanelOpen')
  const setOpen = appStoreActions.setFloatingWorkspacePanelOpen
  const tourInteractionSnapshotRef = useRef<{
    wasPreviouslyInteracted?: boolean
    persisted?: Promise<void>
    recordFeatureInteractionForTour: boolean
  } | null>(null)

  const enabled = useAppStore(selectFloatingWorkspaceEnabled)
  const enabledInSettings = useAppStoreKey(
    'settings',
    (settings) => settings?.floatingTerminalEnabled === true
  )
  // Unhydrated null settings are not a user disable; wait for the atomic settings replacement.
  const settingsHydrated = useAppStoreKey('settings', (settings) => settings != null)
  const triggerLocation = useAppStoreKey(
    'settings',
    (settings) => settings?.floatingTerminalTriggerLocation ?? 'floating-button'
  )
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const visibleTabCount = useAppStore(selectFloatingVisibleTabCount)

  // Return focus to the prior surface when hotkey-minimizing the overlay.
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const returnFocusFrameRef = useRef<number | null>(null)

  const cancelReturnFocusFrame = useCallback((): void => {
    if (returnFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(returnFocusFrameRef.current)
    returnFocusFrameRef.current = null
  }, [])

  const rememberReturnFocus = useCallback((): void => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement)) {
      returnFocusRef.current = null
      return
    }
    if (
      active.closest('[data-floating-terminal-panel]') ||
      active.closest('[data-floating-terminal-toggle]')
    ) {
      return
    }
    returnFocusRef.current = active
  }, [])

  const restoreReturnFocus = useCallback((): void => {
    const target = returnFocusRef.current
    returnFocusRef.current = null
    if (!target || !document.contains(target)) {
      return
    }
    cancelReturnFocusFrame()
    returnFocusFrameRef.current = requestAnimationFrame(() => {
      returnFocusFrameRef.current = null
      if (!document.contains(target)) {
        return
      }
      target.focus({ preventScroll: true })
    })
  }, [cancelReturnFocusFrame])

  const setOpenWithFocus = useCallback(
    (nextOpen: SetStateAction<boolean>): void => {
      const resolvedOpen = typeof nextOpen === 'function' ? nextOpen(open) : nextOpen
      // Telemetry updates Zustand; keep it outside the updater to avoid render-phase writes.
      if (resolvedOpen && !open) {
        tourInteractionSnapshotRef.current = createFloatingWorkspaceTourInteractionSnapshot(
          useAppStore.getState()
        )
        rememberReturnFocus()
      } else if (!resolvedOpen && open) {
        restoreReturnFocus()
      }
      setOpen(resolvedOpen)
      // Persist only an enabled panel; an unhydrated flag must not overwrite restored open state.
      if (enabledInSettings) {
        persistFloatingTerminalPanelOpen(resolvedOpen)
      }
    },
    [enabledInSettings, open, setOpen, rememberReturnFocus, restoreReturnFocus]
  )

  const openMaximized = useCallback((): void => {
    requestFloatingTerminalOpenMaximized()
    setOpenWithFocus(true)
  }, [setOpenWithFocus])

  // Why layout: enable-then-toggle callers dispatch a frame later, which a passive rebind can miss.
  useLayoutEffect(() => {
    const toggleFloatingTerminal = (): void => {
      if (enabled) {
        setOpenWithFocus((current) => !current)
      }
    }
    window.addEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, toggleFloatingTerminal)
    return () => window.removeEventListener(TOGGLE_FLOATING_TERMINAL_EVENT, toggleFloatingTerminal)
  }, [enabled, setOpenWithFocus])

  useEffect(() => {
    // Only hydrated flag-off means disable; closing during settings load would discard restored open state.
    if (settingsHydrated && !enabled) {
      setOpenWithFocus(false)
    }
  }, [settingsHydrated, enabled, setOpenWithFocus])

  const shouldMountPanel = enabled && (open || (enabledInSettings && visibleTabCount > 0))
  // The status bar has no launcher when the saved setting is off.
  const showToggleButton =
    enabled && (!enabledInSettings || triggerLocation === 'floating-button' || !statusBarVisible)
  // Stable identity lets memoized root surfaces skip the App render each workspace switch causes.
  return useMemo(
    () => ({
      cancelReturnFocusFrame,
      enabled,
      open,
      openMaximized,
      setOpenWithFocus,
      // Retain panes’ local state while closed once the floating workspace owns tabs.
      shouldMountPanel,
      showToggleButton,
      tourInteractionSnapshotRef,
      visibleTabCount
    }),
    [
      cancelReturnFocusFrame,
      enabled,
      open,
      openMaximized,
      setOpenWithFocus,
      shouldMountPanel,
      showToggleButton,
      visibleTabCount
    ]
  )
}
