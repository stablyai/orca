import { useCallback } from 'react'
import type { useAppStore } from '@/store'
import type { Worktree } from '#shared/worktree/types'
import { unnestWorktrees } from '../parenting/worktree-unnest'
import { suppressContextMenuFollowUpClick } from './worktree-context-menu-policy'

export function useWorktreeContextMenuSecondaryActions(args: {
  activeContextWorktrees: readonly Worktree[]
  contextMenuOpenedAtRef: React.MutableRefObject<number | null>
  updateWorktreeLineage: ReturnType<typeof useAppStore.getState>['updateWorktreeLineage']
}) {
  const handleRemoveParentLink = useCallback(() => {
    void unnestWorktrees(args.activeContextWorktrees, args.updateWorktreeLineage)
  }, [args])
  const suppressOpeningPointerEvent = useCallback(
    (event: React.SyntheticEvent) =>
      suppressContextMenuFollowUpClick(args.contextMenuOpenedAtRef, event),
    [args]
  )
  return { handleRemoveParentLink, suppressOpeningPointerEvent }
}
