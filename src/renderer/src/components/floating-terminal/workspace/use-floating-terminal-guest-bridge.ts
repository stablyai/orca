import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { closeFloatingGuestTab } from './floating-terminal-close-actions'
import { selectFloatingWorkspaceTabByIndex } from './floating-workspace-terminal-actions'
import {
  FLOATING_WORKSPACE_GUEST_CLOSE_EVENT,
  FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT,
  type FloatingWorkspaceGuestCloseDetail,
  type FloatingWorkspaceGuestSelectIndexDetail
} from '@/components/floating-terminal/workspace/floating-workspace-guest-bridge'
export function useFloatingTerminalGuestBridge(open: boolean): void {
  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return
    }
    const handleGuestClose = (event: Event): void => {
      const detail = (event as CustomEvent<FloatingWorkspaceGuestCloseDetail>).detail
      if (detail) {
        closeFloatingGuestTab(detail.sourceId)
      }
    }
    const handleGuestSelectIndex = (event: Event): void => {
      const detail = (event as CustomEvent<FloatingWorkspaceGuestSelectIndexDetail>).detail
      if (detail) {
        selectFloatingWorkspaceTabByIndex(useAppStore.getState(), detail.index)
      }
    }
    window.addEventListener(FLOATING_WORKSPACE_GUEST_CLOSE_EVENT, handleGuestClose)
    window.addEventListener(FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT, handleGuestSelectIndex)
    return () => {
      window.removeEventListener(FLOATING_WORKSPACE_GUEST_CLOSE_EVENT, handleGuestClose)
      window.removeEventListener(
        FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT,
        handleGuestSelectIndex
      )
    }
  }, [open])
}
