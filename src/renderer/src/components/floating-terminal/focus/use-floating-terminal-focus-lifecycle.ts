import { useEffect } from 'react'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { isNativeChatPromptTarget } from '@/lib/text-input/focus/editable-target'
import { cancelPendingTerminalImeInputContextRefocusIn } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'
import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import { clearFloatingPanelReclaimIntent } from '@/store/workspaces/floating/floating-workspace-focus-reclaim'
import {
  isEventTargetInsideFloatingWorkspacePanel,
  isFloatingWorkspaceTerminalInputTarget,
  recordFloatingWorkspaceUse,
  resetFloatingWorkspaceUse
} from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'

function isFloatingWorkspaceChatComposerTarget(target: HTMLElement): boolean {
  return isEventTargetInsideFloatingWorkspacePanel(target) && isNativeChatPromptTarget(target)
}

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
    const recordUse = (event: Event): void => {
      // A click inside a web page or frame sends neither event and only leaves the element active.
      recordFloatingWorkspaceUse(document.activeElement)
      recordFloatingWorkspaceUse(event.target)
    }
    recordFloatingWorkspaceUse(document.activeElement)
    document.addEventListener('focusin', recordUse)
    document.addEventListener('pointerdown', recordUse, true)
    return () => {
      document.removeEventListener('focusin', recordUse)
      document.removeEventListener('pointerdown', recordUse, true)
      resetFloatingWorkspaceUse()
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return
    }
    let windowFocusReclaimGeneration = 0
    let pendingReclaim: FloatingTerminalFocusLifecycleInput['reclaimTerminalInputOnWindowFocusRef']['current'] =
      null
    let pendingChatComposer: HTMLElement | null = null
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
      pendingChatComposer = null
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
      pendingChatComposer = null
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
      // A webview takes focus from its renderer window. Blurring it here evicts the guest.
      if (active.tagName === 'WEBVIEW') {
        return
      }
      // Keep the chat caret: blurring the composer is what loses focus after Cmd+Tab.
      if (isFloatingWorkspaceChatComposerTarget(active)) {
        pendingChatComposer = active
        return
      }
      active.blur()
    }
    const handleWindowFocus = (): void => {
      const chatComposer = pendingChatComposer
      pendingChatComposer = null
      if (chatComposer) {
        windowFocusReclaimGeneration += 1
        const panel = panelRef.current
        const active = document.activeElement
        if (chatComposer.isConnected && panel?.contains(chatComposer)) {
          if (active === chatComposer || chatComposer.contains(active)) {
            reportFloatingFocus(chatComposer)
            return
          }
          if (active === null || active === document.body) {
            chatComposer.focus({ preventScroll: true })
            reportFloatingFocus(chatComposer)
            return
          }
        }
      }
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
      pendingChatComposer = null
      reclaimTerminalInputOnWindowFocusRef.current = null
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [activeTerminalId, open, panelRef, reclaimTerminalInputOnWindowFocusRef])
}
