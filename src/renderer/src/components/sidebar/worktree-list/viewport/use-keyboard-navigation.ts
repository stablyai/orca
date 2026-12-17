import { useCallback, useMemo } from 'react'
import type React from 'react'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { useWorktreeListKeyboardNavigation } from '../navigation/use-keyboard'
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
  const navigation = useWorktreeListKeyboardNavigation({
    rows: props.rows,
    activeWorktreeId: props.activeWorktreeId,
    activeWorkspaceExecutionHostId: props.activeWorkspaceExecutionHostId,
    pinnedDisplayPolicy: props.pinnedDisplayPolicy,
    scrollRef,
    activeModal: props.activeModal,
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
  const selectedParent =
    props.focusedWorktree ??
    (props.selectedWorktrees.length === 1 ? props.selectedWorktrees[0] : null)
  const containerProps = useMemo(
    () => ({
      'data-selected-worktree-id': selectedParent?.id,
      'data-selected-worktree-owner': selectedParent
        ? worktreeOwnerIdentity(selectedParent)
        : undefined,
      onKeyDown: handleContainerKeyDown,
      onKeyUp: handleContainerKeyUp,
      onFocus: handleSidebarListFocus,
      onBlur: handleContainerBlur,
      onPointerDownCapture: handleSidebarListPointerDownCapture
    }),
    [selectedParent, handleContainerKeyDown, handleContainerKeyUp, handleContainerBlur]
  )
  return {
    containerProps,
    keyboardPreview: navigation.keyboardPreview
  }
}
