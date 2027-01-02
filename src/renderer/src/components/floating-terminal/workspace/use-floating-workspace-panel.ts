import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type SetStateAction
} from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  TOGGLE_FLOATING_TERMINAL_EVENT,
  requestFloatingTerminalOpenMaximized
} from '@/store/workspaces/floating/floating-workspace-open-intent'
import { createFloatingWorkspaceTourInteractionSnapshot } from '@/components/floating-terminal/workspace/floating-workspace-tour-interaction-snapshot'
import { persistFloatingTerminalPanelOpen } from '@/store/workspaces/floating/floating-terminal-panel-view-state'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFloatingVisibleTabCount,
  selectFloatingWorkspaceEnabled
} from '../../../store/workspaces/floating/floating-workspace-panel-selector'
import { returnFocusAfterCancel } from '@/components/dismiss/use-cancelled-dialog-focus'
import { isMainWindow, isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  claimFloatingTerminalForThisWindow,
  isFloatingTerminalOwnedByThisWindow,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { appStoreActions } from '@/store/actions'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'

export type FloatingWorkspacePanelState = ReturnType<typeof useFloatingWorkspacePanel>

/** Persist floating-overlay state and return focus on close, including external toggle/disable requests. */
export function useFloatingWorkspacePanel() {
  const open = useAppStoreKey('floatingWorkspacePanelOpen')
  const setOpen = appStoreActions.setFloatingWorkspacePanelOpen
  const ownershipIndex = useWindowOwnershipIndex()
  const isOwnedByThisWindow = isFloatingTerminalOwnedByThisWindow(ownershipIndex)
  const effectiveOpen = open && isOwnedByThisWindow
  const claimRequestSeqRef = useRef(0)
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
  const sessionReady = useAppStoreKey('workspaceSessionReady')
  const hasRootGroup = useAppStoreKey(
    'groupsByWorktree',
    (groups) => (groups[FLOATING_TERMINAL_WORKTREE_ID]?.length ?? 0) > 0
  )

  // Frames draw only workspaces with a group; the main view creates one for the active workspace, never for this one.
  useEffect(() => {
    if (enabled && isOwnedByThisWindow && sessionReady && !hasRootGroup) {
      appStoreActions.ensureWorktreeRootGroup(FLOATING_TERMINAL_WORKTREE_ID)
    }
  }, [enabled, isOwnedByThisWindow, sessionReady, hasRootGroup])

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
    cancelReturnFocusFrame()
    returnFocusFrameRef.current = requestAnimationFrame(() => {
      returnFocusFrameRef.current = null
      if (target && document.contains(target)) {
        target.focus({ preventScroll: true })
      } else {
        // Opened with its button: the press had taken the keyboard from where it was.
        const focused = document.activeElement
        // A retained panel still holds the focus in the frame that hides it.
        if (
          focused instanceof HTMLElement &&
          focused.closest('[data-floating-terminal-panel][inert]')
        ) {
          focused.blur()
        }
        returnFocusAfterCancel(null)
      }
    })
  }, [cancelReturnFocusFrame])

  const setOpenWithFocus = useCallback(
    (nextOpen: SetStateAction<boolean>): void => {
      const resolvedOpen = typeof nextOpen === 'function' ? nextOpen(effectiveOpen) : nextOpen
      const seq = claimRequestSeqRef.current + 1
      claimRequestSeqRef.current = seq

      if (resolvedOpen && !isFloatingTerminalOwnedByThisWindow()) {
        const showClaimFailedToast = (): void => {
          toast.error(
            translate(
              'floatingTerminal.claimFailed',
              'Could not move floating terminal to this window.'
            )
          )
        }
        // Summon floating terminal into this window (attach, not restart) before opening the panel.
        void claimFloatingTerminalForThisWindow()
          .then((claimed) => {
            if (claimRequestSeqRef.current !== seq) {
              return
            }
            // Re-check ownership before reporting failure: a concurrent close of the old holder may have already returned it here.
            if (!claimed && !isFloatingTerminalOwnedByThisWindow()) {
              showClaimFailedToast()
              return
            }
            tourInteractionSnapshotRef.current = createFloatingWorkspaceTourInteractionSnapshot(
              useAppStore.getState()
            )
            rememberReturnFocus()
            setOpen(true)
            if (enabledInSettings && isMainWindow()) {
              persistFloatingTerminalPanelOpen(true)
            }
          })
          .catch(() => {
            if (claimRequestSeqRef.current !== seq) {
              return
            }
            if (!isFloatingTerminalOwnedByThisWindow()) {
              showClaimFailedToast()
            }
          })
        return
      }

      // Telemetry updates Zustand; keep it outside the updater to avoid render-phase writes.
      if (resolvedOpen && !effectiveOpen) {
        tourInteractionSnapshotRef.current = createFloatingWorkspaceTourInteractionSnapshot(
          useAppStore.getState()
        )
        rememberReturnFocus()
      } else if (!resolvedOpen && effectiveOpen) {
        restoreReturnFocus()
      }
      setOpen(resolvedOpen)
      // Persist open only in main (summons into a secondary window are ephemeral), while any window may persist close.
      if (enabledInSettings && (!resolvedOpen || isMainWindow())) {
        persistFloatingTerminalPanelOpen(resolvedOpen)
      }
    },
    [enabledInSettings, effectiveOpen, setOpen, rememberReturnFocus, restoreReturnFocus]
  )

  // Close locally (without persisting closed) when another window claims the floating terminal.
  useEffect(() => {
    if (!isOwnedByThisWindow && open) {
      setOpen(false)
    }
  }, [isOwnedByThisWindow, open, setOpen])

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

  const shouldMountPanel =
    enabled && isOwnedByThisWindow && (effectiveOpen || (enabledInSettings && visibleTabCount > 0))
  // A tab window can't take the floating workspace from the window that has it.
  // The status bar has no launcher when the saved setting is off.
  const showToggleButton =
    !isTabWindow() &&
    enabled &&
    (!enabledInSettings || triggerLocation === 'floating-button' || !statusBarVisible)
  // Stable identity lets memoized root surfaces skip the App render each workspace switch causes.
  return useMemo(
    () => ({
      cancelReturnFocusFrame,
      enabled,
      open: effectiveOpen,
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
      effectiveOpen,
      openMaximized,
      setOpenWithFocus,
      shouldMountPanel,
      showToggleButton,
      visibleTabCount
    ]
  )
}
