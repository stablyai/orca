import { useCallback } from 'react'
import { findCmdJTaskWorkspace, openCmdJTask } from '../../cmd-j/task-search-activation'
import type { CmdJTaskSearchResult } from '../../cmd-j/task-search-results'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteTaskSearch } from './use-worktree-jump-palette-task-search'

type Input = Pick<
  WorktreeJumpPaletteStoreState,
  'visible' | 'workspaces' | 'recordFeatureInteraction'
> &
  Pick<WorktreeJumpPaletteTaskSearch, 'taskItems'> & {
    handleSelectWorktree: (worktree: Worktree) => void
    dismissForSelection: () => void
  }

export function useWorktreeJumpPaletteTaskSelection({
  visible,
  taskItems,
  workspaces,
  handleSelectWorktree,
  recordFeatureInteraction,
  dismissForSelection
}: Input) {
  return useCallback(
    (result: CmdJTaskSearchResult, createWorkspace = false) => {
      if (!visible || !taskItems.some((item) => item.id === result.id)) {
        return
      }
      const existing = !createWorkspace && findCmdJTaskWorkspace(result, workspaces)
      if (existing) {
        handleSelectWorktree(existing)
        return
      }
      dismissForSelection()
      openCmdJTask(result, createWorkspace)
      recordFeatureInteraction('cmd-j')
    },
    [
      visible,
      taskItems,
      workspaces,
      handleSelectWorktree,
      recordFeatureInteraction,
      dismissForSelection
    ]
  )
}
