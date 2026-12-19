import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import {
  useWorktreeParentPickerTransition,
  type PendingParentPicker
} from '../parenting/use-worktree-parent-picker-transition'

export function useWorktreeContextMenuLifecycle({
  worktree,
  scopeRef,
  menuOpen,
  setMenuOpenState,
  createGroupDialogOpen,
  createGroupDialogActiveRef,
  onLifecycleComplete
}: {
  worktree: Worktree
  scopeRef: RefObject<HTMLDivElement | null>
  menuOpen: boolean
  setMenuOpenState: (open: boolean) => void
  createGroupDialogOpen: boolean
  createGroupDialogActiveRef: RefObject<boolean>
  onLifecycleComplete?: () => void
}) {
  const [parentPicker, setParentPicker] = useState<PendingParentPicker | 'pending' | null>(null)
  const [parentPickerOpen, setParentPickerOpen] = useState(false)
  const pendingParentPickerRef = useRef<PendingParentPicker | null>(null)
  const parentPickerFallbackTimerRef = useRef<number | null>(null)
  const parentPickerUnmountTimerRef = useRef<number | null>(null)
  const lifecycleStartedRef = useRef(false)

  useEffect(() => {
    if (!onLifecycleComplete) {
      return
    }
    if (menuOpen) {
      lifecycleStartedRef.current = true
    }
    if (
      !lifecycleStartedRef.current ||
      menuOpen ||
      createGroupDialogOpen ||
      createGroupDialogActiveRef.current ||
      parentPicker !== null ||
      pendingParentPickerRef.current !== null
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      if (createGroupDialogActiveRef.current || pendingParentPickerRef.current !== null) {
        return
      }
      lifecycleStartedRef.current = false
      onLifecycleComplete?.()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [
    createGroupDialogActiveRef,
    createGroupDialogOpen,
    menuOpen,
    onLifecycleComplete,
    parentPicker
  ])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpenState(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen, setMenuOpenState])

  useEffect(
    () => () => {
      window.clearTimeout(parentPickerFallbackTimerRef.current ?? undefined)
      window.clearTimeout(parentPickerUnmountTimerRef.current ?? undefined)
    },
    []
  )

  const { handleOpenParentPicker, handleParentPickerOpenChange, settlePendingParentPicker } =
    useWorktreeParentPickerTransition({
      fallbackTimerRef: parentPickerFallbackTimerRef,
      menuOpen,
      pendingRef: pendingParentPickerRef,
      scopeRef,
      setMenuOpenState,
      setParentPicker,
      setParentPickerOpen,
      unmountTimerRef: parentPickerUnmountTimerRef,
      worktree
    })

  const handleCloseAutoFocus = useCallback(
    (event: Event): 'parent-picker' | void => {
      const canceled = event.defaultPrevented
      // Suppress Radix focus restoration to a hidden trigger that can scroll the virtual list after Sleep/Delete.
      event.preventDefault()
      if (pendingParentPickerRef.current) {
        settlePendingParentPicker(canceled)
        return 'parent-picker'
      }
      if (canceled) {
        return
      }
      const sidebar = scopeRef.current?.closest('[data-worktree-sidebar]')
      if (!(sidebar instanceof HTMLElement)) {
        return
      }
      const active = sidebar.ownerDocument.activeElement
      // Why: an outside click, or a dialog opened by an item, already owns focus (#46550).
      if (active && active !== sidebar.ownerDocument.body && !sidebar.contains(active)) {
        return
      }
      sidebar.focus({ preventScroll: true })
    },
    [settlePendingParentPicker, scopeRef]
  )

  return {
    handleCloseAutoFocus,
    handleOpenParentPicker,
    handleParentPickerOpenChange,
    parentPicker: parentPicker === 'pending' ? null : parentPicker,
    parentPickerOpen
  }
}
