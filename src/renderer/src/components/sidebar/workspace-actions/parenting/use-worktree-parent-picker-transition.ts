import { useCallback } from 'react'
import { getOverlayFocusOwners } from '@/lib/overlay-interaction/overlay-focus-ownership'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getWorktreeParentPickerAnchor,
  PARENT_PICKER_EXIT_ANIMATION_MS
} from '../context-menu/worktree-context-menu-policy'

/** The clicked row itself: a same-id twin on another host must never become the child. */
export type PendingParentPicker = { child: Worktree; anchorElement: HTMLElement }

function clearPickerTimer(timer: React.MutableRefObject<number | null>): void {
  window.clearTimeout(timer.current ?? undefined)
  timer.current = null
}

export function useWorktreeParentPickerTransition(args: {
  fallbackTimerRef: React.MutableRefObject<number | null>
  menuOpen: boolean
  pendingRef: React.MutableRefObject<PendingParentPicker | null>
  scopeRef: React.RefObject<HTMLDivElement | null>
  setMenuOpenState: (open: boolean) => void
  setParentPicker: (picker: PendingParentPicker | 'pending' | null) => void
  setParentPickerOpen: (open: boolean) => void
  unmountTimerRef: React.MutableRefObject<number | null>
  worktree: Worktree
}) {
  const settlePendingParentPicker = useCallback(
    (canceled: boolean) => {
      const pending = args.pendingRef.current
      if (!pending) {
        return
      }
      clearPickerTimer(args.fallbackTimerRef)
      clearPickerTimer(args.unmountTimerRef)
      if (canceled) {
        args.pendingRef.current = null
        args.setParentPickerOpen(false)
        args.setParentPicker(null)
        return
      }
      args.fallbackTimerRef.current = window.setTimeout(() => {
        if (args.pendingRef.current !== pending) {
          return
        }
        args.fallbackTimerRef.current = null
        args.pendingRef.current = null
        const { activeElement, body, documentElement } = pending.anchorElement.ownerDocument
        if (
          (activeElement?.isConnected &&
            activeElement !== body &&
            activeElement !== documentElement) ||
          getOverlayFocusOwners().length > 0
        ) {
          args.setParentPicker(null)
          return
        }
        args.setParentPicker(pending)
        args.setParentPickerOpen(true)
      }, 0)
    },
    [args]
  )
  const handleParentPickerOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        return
      }
      args.setParentPickerOpen(false)
      args.unmountTimerRef.current = window.setTimeout(() => {
        args.unmountTimerRef.current = null
        args.setParentPicker(null)
      }, PARENT_PICKER_EXIT_ANIMATION_MS)
    },
    [args]
  )
  const handleOpenParentPicker = useCallback(
    (event?: { preventDefault: () => void }) => {
      event?.preventDefault()
      const anchorElement = getWorktreeParentPickerAnchor(args.scopeRef.current, args.worktree.id)
      if (!anchorElement) {
        return
      }
      clearPickerTimer(args.fallbackTimerRef)
      clearPickerTimer(args.unmountTimerRef)
      args.pendingRef.current = { child: args.worktree, anchorElement }
      args.setParentPickerOpen(false)
      // The lifecycle effect needs to observe a canceled transition even if the menu is already closed.
      args.setParentPicker('pending')
      args.setMenuOpenState(false)
      // An open menu owns the handoff until Radix releases its focus scope, even during a suspended exit.
      if (!args.menuOpen) {
        settlePendingParentPicker(false)
      }
    },
    [args, settlePendingParentPicker]
  )
  return { handleOpenParentPicker, handleParentPickerOpenChange, settlePendingParentPicker }
}
