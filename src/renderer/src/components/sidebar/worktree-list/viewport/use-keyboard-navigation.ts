import { useCallback, useLayoutEffect, useMemo } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { textInputOwnsComposition } from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import { useSidebarWorkspaceDeleteKeyboard } from '../navigation/use-sidebar-workspace-delete-keyboard'
import { useSidebarWorkspaceStatusKeyboard } from '../navigation/use-sidebar-workspace-status-keyboard'
import { focusActiveWorkspaceSurfaceFromSidebar } from '../navigation/focus-workspace-surface'
import { useWorktreeListShortcuts } from '../navigation/WorktreeListShortcutKeyboard'
import { useWorkspaceNeighborPrewarm } from '../navigation/use-neighbor-prewarm'
import { useSidebarKeyboardPreview } from '../navigation/sidebar-keyboard-cycle-state'
import { resolveSidebarWorkspaceDeleteIntent } from '../navigation/sidebar-workspace-delete'
import {
  handleSidebarListBlur,
  handleSidebarListFocus,
  handleSidebarListPointerDownCapture
} from '../navigation/list-pointer-focus'
import type { VirtualizedWorktreeViewportProps } from './viewport-props'

export function useWorktreeViewportKeyboardNavigation(args: {
  props: VirtualizedWorktreeViewportProps
  scrollRef: React.RefObject<HTMLDivElement | null>
  markDirectScrollInput: () => void
}) {
  const { props, scrollRef, markDirectScrollInput } = args
  useWorkspaceNeighborPrewarm(props)
  const { setViewport, keybindings, deleteSelection, commitPreview, navigateWorktree } =
    useWorktreeListShortcuts()
  const { handleDeleteKeyDown, handleContainerKeyUp, resetDeleteGesture } =
    useSidebarWorkspaceDeleteKeyboard({
      keybindings,
      deleteSelection,
      resolveDeleteIntent: () =>
        resolveSidebarWorkspaceDeleteIntent({
          selectedWorktrees: props.selectedWorktrees,
          focusedWorktree: props.focusedWorktree ?? null,
          repoMap: props.repoMap
        })
    })
  const { handleStatusKeyDown, handleStatusKeyUp, resetStatusGesture, statusPicker } =
    useSidebarWorkspaceStatusKeyboard({
      keybindings,
      selectedWorktrees: props.selectedWorktrees,
      focusedWorktree: props.focusedWorktree,
      onMoveWorktreesToStatus: props.onMoveWorktreesToStatus
    })
  useLayoutEffect(() => {
    setViewport({
      rows: props.rows,
      pinnedDisplayPolicy: props.pinnedDisplayPolicy,
      scrollRef,
      markDirectScrollInput,
      onKeyboardSelect: props.onKeyboardSelect,
      focusedWorktree: props.focusedWorktree,
      focusedWorkspaceExecutionHostId: props.focusedWorkspaceExecutionHostId,
      resetDeleteGesture,
      resetStatusGesture
    })
    return () => setViewport(null)
  }, [setViewport, props, scrollRef, markDirectScrollInput, resetDeleteGesture, resetStatusGesture])

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (textInputOwnsComposition(e.nativeEvent)) {
        resetDeleteGesture()
        resetStatusGesture()
        return
      }
      if (
        e.defaultPrevented ||
        e.target !== e.currentTarget ||
        useAppStore.getState().activeModal !== 'none' ||
        hasVisibleOverlay()
      ) {
        return
      }
      if (handleDeleteKeyDown(e)) {
        return
      }
      if (handleStatusKeyDown(e)) {
        return
      }
      const modified = e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
      if (!modified && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // The focused DOM node owns navigation, including while a new terminal mounts.
        e.currentTarget.setAttribute('data-keyboard-navigation', '')
        markDirectScrollInput()
        navigateWorktree(e.key === 'ArrowUp' ? 'up' : 'down', e.repeat, true)
        e.preventDefault()
      } else if (e.key === 'Enter') {
        commitPreview()
        focusActiveWorkspaceSurfaceFromSidebar(e.currentTarget)
        e.preventDefault()
      } else if (['PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
        markDirectScrollInput()
      }
    },
    [
      commitPreview,
      handleDeleteKeyDown,
      handleStatusKeyDown,
      resetDeleteGesture,
      resetStatusGesture,
      navigateWorktree,
      markDirectScrollInput
    ]
  )

  const handleCombinedContainerKeyUp = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      handleContainerKeyUp(e)
      handleStatusKeyUp(e)
    },
    [handleContainerKeyUp, handleStatusKeyUp]
  )

  const handleContainerBlur = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      resetDeleteGesture()
      resetStatusGesture()
      handleSidebarListBlur(event)
    },
    [resetDeleteGesture, resetStatusGesture]
  )
  const containerProps = useMemo(
    () => ({
      onKeyDown: handleContainerKeyDown,
      onKeyUp: handleCombinedContainerKeyUp,
      onFocus: handleSidebarListFocus,
      onBlur: handleContainerBlur,
      onPointerDownCapture: handleSidebarListPointerDownCapture
    }),
    [handleContainerKeyDown, handleCombinedContainerKeyUp, handleContainerBlur]
  )
  return {
    containerProps,
    statusPicker,
    keyboardPreview: useSidebarKeyboardPreview({
      worktreeId: props.activeWorktreeId,
      executionHostId: props.activeWorkspaceExecutionHostId
    })
  }
}
