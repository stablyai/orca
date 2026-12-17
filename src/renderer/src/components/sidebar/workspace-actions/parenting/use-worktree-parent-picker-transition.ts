import { useCallback } from 'react'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getWorktreeParentPickerAnchor,
  PARENT_PICKER_EXIT_ANIMATION_MS
} from '../context-menu/worktree-context-menu-policy'

/** The clicked row itself: a same-id twin on another host must never become the child. */
export type PendingParentPicker = { child: Worktree; anchorElement: HTMLElement }

export function useWorktreeParentPickerTransition(args: {
  fallbackTimerRef: React.MutableRefObject<number | null>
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
      if (args.fallbackTimerRef.current != null) {
        window.clearTimeout(args.fallbackTimerRef.current)
        args.fallbackTimerRef.current = null
      }
      if (canceled) {
        args.pendingRef.current = null
        args.setParentPicker(null)
        return
      }
      if (args.unmountTimerRef.current != null) {
        window.clearTimeout(args.unmountTimerRef.current)
        args.unmountTimerRef.current = null
      }
      args.fallbackTimerRef.current = window.setTimeout(() => {
        args.fallbackTimerRef.current = null
        args.pendingRef.current = null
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
      args.pendingRef.current = { child: args.worktree, anchorElement }
      // The lifecycle effect needs to observe a canceled transition even if the menu is already closed.
      args.setParentPicker('pending')
      args.setMenuOpenState(false)
      window.clearTimeout(args.fallbackTimerRef.current ?? undefined)
      args.fallbackTimerRef.current = window.setTimeout(() => settlePendingParentPicker(false), 50)
    },
    [args, settlePendingParentPicker]
  )
  return { handleOpenParentPicker, handleParentPickerOpenChange, settlePendingParentPicker }
}
