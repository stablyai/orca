import { useCallback, useMemo } from 'react'
import type React from 'react'
import { useKeyboardViewport } from '../navigation/WorktreeListShortcutKeyboard'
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
  const navigation = useKeyboardViewport({
    rows: props.rows,
    pinnedDisplayPolicy: props.pinnedDisplayPolicy,
    scrollRef,
    markDirectScrollInput,
    onKeyboardSelect: props.onKeyboardSelect,
    focusedWorktree: props.focusedWorktree,
    focusedWorkspaceExecutionHostId: props.focusedWorkspaceExecutionHostId,
    resolveDeleteIntent: () =>
      resolveSidebarWorkspaceDeleteIntent({
        selectedWorktrees: props.selectedWorktrees,
        focusedWorktree: props.focusedWorktree ?? null,
        repoMap: props.repoMap
      })
  })
  const {
    handleContainerKeyDown,
    handleContainerKeyUp,
    handleContainerBlur: resetDeleteOnBlur
  } = navigation
  const handleContainerBlur = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      resetDeleteOnBlur()
      handleSidebarListBlur(event)
    },
    [resetDeleteOnBlur]
  )
  const containerProps = useMemo(
    () => ({
      onKeyDown: handleContainerKeyDown,
      onKeyUp: handleContainerKeyUp,
      onFocus: handleSidebarListFocus,
      onBlur: handleContainerBlur,
      onPointerDownCapture: handleSidebarListPointerDownCapture
    }),
    [handleContainerKeyDown, handleContainerKeyUp, handleContainerBlur]
  )
  return {
    containerProps,
    keyboardPreview: useSidebarKeyboardPreview({
      worktreeId: props.activeWorktreeId,
      executionHostId: props.activeWorkspaceExecutionHostId
    })
  }
}
