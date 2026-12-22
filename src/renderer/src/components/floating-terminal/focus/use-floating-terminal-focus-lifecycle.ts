import { useEffect } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { cancelPendingTerminalImeInputContextRefocusIn } from '@/components/terminal-pane/input/ime/terminal-ime-input-context-refresh'
import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import { clearFloatingPanelReclaimIntent } from '@/components/floating-terminal/focus/floating-workspace-focus-reclaim'
import { isFloatingWorkspaceTerminalInputTarget } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'

type FloatingTerminalFocusLifecycleInput = { activeTerminalId: string | null } & Pick<
  FloatingTerminalPanelLocalState,
  'panelRef' | 'reclaimTerminalInputOnWindowFocusRef'
> & {
    open: boolean
  }

export function useFloatingTerminalFocusLifecycle({
  activeTerminalId,
  panelRef,
  reclaimTerminalInputOnWindowFocusRef,
  open
}: FloatingTerminalFocusLifecycleInput): void {
  useEffect(() => {
    if (!open) {
      reportFloatingFocus(null, true)
      clearFloatingPanelReclaimIntent()
    }
    return () => {
      reportFloatingFocus(null, true)
      clearFloatingPanelReclaimIntent()
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return
    }
    let windowFocusReclaimGeneration = 0
    let pendingReclaim: FloatingTerminalFocusLifecycleInput['reclaimTerminalInputOnWindowFocusRef']['current'] =
      null
    const handleOutsidePointerDown = (event: PointerEvent): void => {
      const panel = panelRef.current
      if (
        !panel ||
        !(event.target instanceof Node) ||
        panel.contains(event.target) ||
        isFocusKeepingPress(event.target, event.button)
      ) {
        return
      }
      windowFocusReclaimGeneration += 1
      pendingReclaim = null
      reclaimTerminalInputOnWindowFocusRef.current = null
      cancelPendingTerminalImeInputContextRefocusIn(panel)
      reportFloatingFocus(null, true)
      clearFloatingPanelReclaimIntent()
      const active = document.activeElement
      if (active instanceof HTMLElement && panel.contains(active)) {
        active.blur()
      }
    }
    const handleWindowBlur = (): void => {
      windowFocusReclaimGeneration += 1
      const interruptedReclaim = pendingReclaim
      pendingReclaim = null
      const panel = panelRef.current
      const active = document.activeElement
      reclaimTerminalInputOnWindowFocusRef.current = null
      if (!panel || !(active instanceof HTMLElement) || !panel.contains(active)) {
        reportFloatingFocus(null, true)
        if (interruptedReclaim && (active === null || active === document.body)) {
          reclaimTerminalInputOnWindowFocusRef.current = interruptedReclaim
        }
        return
      }
      reportFloatingFocus(null, true)
      clearFloatingPanelReclaimIntent()
      if (isFloatingWorkspaceTerminalInputTarget(active)) {
        reclaimTerminalInputOnWindowFocusRef.current = {
          helper: active,
          leafId: active.closest('[data-leaf-id]')?.getAttribute('data-leaf-id') ?? null
        }
        return
      }
      active.blur()
    }
    const handleWindowFocus = (): void => {
      const reclaim = reclaimTerminalInputOnWindowFocusRef.current
      if (!reclaim) {
        return
      }
      windowFocusReclaimGeneration += 1
      const reclaimGeneration = windowFocusReclaimGeneration
      reclaimTerminalInputOnWindowFocusRef.current = null
      const panel = panelRef.current
      const active = document.activeElement
      if (
        panel &&
        active instanceof HTMLElement &&
        panel.contains(active) &&
        isFloatingWorkspaceTerminalInputTarget(active)
      ) {
        pendingReclaim = null
        reportFloatingFocus(active)
        return
      }
      if ((active === null || active === document.body) && activeTerminalId) {
        if (reclaim.helper.isConnected && panel?.contains(reclaim.helper)) {
          pendingReclaim = null
          return
        }
        pendingReclaim = reclaim
        focusTerminalTabSurface(activeTerminalId, reclaim.leafId, {
          onlyIfFocusUnclaimed: true,
          shouldFocus: () => {
            if (windowFocusReclaimGeneration !== reclaimGeneration) {
              return false
            }
            pendingReclaim = null
            return true
          },
          onImeRefocusSkipped: (nextActive) => reportFloatingFocus(nextActive),
          refreshImeContext: true
        })
      }
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown, true)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      windowFocusReclaimGeneration += 1
      pendingReclaim = null
      reclaimTerminalInputOnWindowFocusRef.current = null
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [activeTerminalId, open, panelRef, reclaimTerminalInputOnWindowFocusRef])
}
