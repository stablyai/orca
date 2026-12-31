import { draggedWorktreeCopiesOf } from '../../worktree-list/drag/dragged-worktree-copies'
import React, { useCallback } from 'react'

import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { runWorktreeDelete } from '../../workspace-actions/deletion/delete-worktree-flow'
import { deleteFolderWorkspaceUnlessUnsaved } from '../../workspace-actions/deletion/folder-workspace-delete'
import {
  requestThreadDelete,
  threadDeleteTargets
} from '../../workspace-actions/deletion/thread-workspace-delete'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { isEventTargetInsideCurrentTarget } from './worktree-card-dom-events'
import type { ResolvedWorktreeCardProps } from './worktree-card-model'
import { writeWorkspaceDragData } from '../../workspace-status/presentation/workspace-status-drag-data'
import type { useWorktreeCardLinkedDetails } from '../details/use-worktree-card-linked-details'
import type { useWorktreeCardReviewDetails } from '../details/use-worktree-card-review-details'
import { getUnreadToggleTooltip } from '../surface/WorktreeCardStatusSlot'

type LinkedDetails = ReturnType<typeof useWorktreeCardLinkedDetails>
type ReviewDetails = ReturnType<typeof useWorktreeCardReviewDetails>

export function useWorktreeCardWorkspaceActions({
  worktree,
  compactLine,
  lineageChildCount,
  lineageCollapsed,
  onLineageToggle,
  isMultiSelected,
  selectedWorktrees,
  onCardDragStart,
  onCardDragEnd,
  onContextMenuSelect,
  folderWorkspaceId,
  isDeleting,
  showDeleteQuickAction
}: Pick<
  ResolvedWorktreeCardProps,
  | 'worktree'
  | 'compactLine'
  | 'lineageChildCount'
  | 'lineageCollapsed'
  | 'onLineageToggle'
  | 'isMultiSelected'
  | 'selectedWorktrees'
  | 'onCardDragStart'
  | 'onCardDragEnd'
  | 'onContextMenuSelect'
> &
  Pick<LinkedDetails, 'isDeleting'> &
  Pick<ReviewDetails, 'folderWorkspaceId'> & {
    showDeleteQuickAction: boolean
  }) {
  const t = useTranslate()
  const handleWorkspaceQuickAction = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (showDeleteQuickAction) {
        if (isThreadWorktree(worktree)) {
          void requestThreadDelete(threadDeleteTargets([worktree]))
          return
        }
        if (folderWorkspaceId) {
          void deleteFolderWorkspaceUnlessUnsaved(
            useAppStore.getState,
            folderWorkspaceId,
            worktree.hostId
          )
          return
        }
        // Qualify deletion with the row’s host so a twin with the same repo/path ID cannot be removed.
        runWorktreeDelete(worktree.id, worktree.hostId ? { expectedHostId: worktree.hostId } : {})
      }
    },
    [folderWorkspaceId, showDeleteQuickAction, worktree]
  )
  const unreadTooltip = getUnreadToggleTooltip(worktree.isUnread)
  // A one-line card folds with the chevron at its end instead.
  const showLineageChildChip =
    !compactLine && lineageChildCount > 0 && onLineageToggle !== undefined
  const lineageChildAriaLabel = showLineageChildChip
    ? lineageCollapsed
      ? t(
          'auto.components.sidebar.WorktreeList.showChildWorkspaces',
          'Show {{count}} child workspaces',
          { count: lineageChildCount, defaultValue_one: 'Show {{count}} child workspace' }
        )
      : t(
          'auto.components.sidebar.WorktreeList.hideChildWorkspaces',
          'Hide {{count}} child workspaces',
          { count: lineageChildCount, defaultValue_one: 'Hide {{count}} child workspace' }
        )
    : ''
  const childWorkspaceShortLabel = showLineageChildChip
    ? t('auto.components.sidebar.WorktreeList.childCount', '{{count}} children', {
        count: lineageChildCount,
        defaultValue_one: '{{count}} child'
      })
    : ''

  const handleDragStart = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!isEventTargetInsideCurrentTarget(event.currentTarget, event.target)) {
        event.preventDefault()
        return
      }
      if (isDeleting) {
        event.preventDefault()
        return
      }
      const draggedCopies = draggedWorktreeCopiesOf(
        worktree,
        selectedWorktrees,
        Boolean(isMultiSelected && selectedWorktrees && selectedWorktrees.length > 1)
      )
      writeWorkspaceDragData(
        event.dataTransfer,
        draggedCopies.map((copy) => copy.id)
      )
      onCardDragStart?.(event, worktree.id, draggedCopies)
    },
    [isDeleting, isMultiSelected, onCardDragStart, selectedWorktrees, worktree]
  )

  const handleDragEnd = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!isEventTargetInsideCurrentTarget(event.currentTarget, event.target)) {
        return
      }
      onCardDragEnd?.(event)
    },
    [onCardDragEnd]
  )

  const handleContextMenuSelect = useCallback(
    (event: React.MouseEvent<HTMLElement>) => onContextMenuSelect?.(event, worktree) ?? [worktree],
    [onContextMenuSelect, worktree]
  )

  const stopQuickActionPointerPropagation = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      // Why: document-level pointer handling dismisses the Kanban board; quick actions must not count as card activation.
      event.stopPropagation()
    },
    []
  )

  return {
    handleWorkspaceQuickAction,
    unreadTooltip,
    lineageChildAriaLabel,
    childWorkspaceShortLabel,
    showLineageChildChip,
    handleDragStart,
    handleDragEnd,
    handleContextMenuSelect,
    stopQuickActionPointerPropagation
  }
}
