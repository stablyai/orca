import { getCachedHasAnyWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { useCallback, useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition
} from '../../../../../../shared/worktree/types'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import type { WorktreeReorderArgs, WorktreeStatusDropAtIndexArgs } from './drop-commit-context'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'
import type * as WorktreeStatusMutationCommands from './worktree-status-mutation-commands'

type Commands = typeof WorktreeStatusMutationCommands

let loadedCommands: Commands | null = null
// Drop and status writes load with the first workspace row, so an empty Landing never fetches them.
const commands = createLazyEventBridge(
  () => import('./worktree-status-mutation-commands').then((module) => (loadedCommands = module)),
  'worktree-status-mutation-commands'
)
// Writes made before the commands load run in arrival order once they do; a reload would lose them.
const runCommand = (run: (module: Commands) => unknown): void =>
  commands.runConsumed(run, () =>
    toast.error(
      translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."),
      {
        id: 'workspace-change-not-saved'
      }
    )
  )

export function useWorktreeStatusMutations(args: {
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  sortBy: SortBy
}) {
  const { workspaceStatuses, sortBy } = args
  const hasWorkspaces = useAppStoreFields(
    ['worktreesByRepo', 'folderWorkspaces'],
    (state) =>
      selectFolderWorkspaces(state).length > 0 ||
      getCachedHasAnyWorktrees(selectWorktreesByRepo(state))
  )

  useEffect(() => {
    if (hasWorkspaces) {
      void commands.preload()
    }
  }, [hasWorkspaces])

  const moveWorktreesToStatus = useCallback(
    (
      worktreeIds: readonly string[],
      status: WorkspaceStatus,
      draggedCopies?: DraggedWorktreeCopies
    ) =>
      runCommand((module) =>
        module.moveWorktreesToStatus(
          { workspaceStatuses, sortBy },
          worktreeIds,
          status,
          draggedCopies
        )
      ),
    [sortBy, workspaceStatuses]
  )

  const moveWorktreeToStatus = useCallback(
    (worktreeId: string, status: WorkspaceStatus) =>
      runCommand((module) =>
        module.moveWorktreeToStatus({ workspaceStatuses, sortBy }, worktreeId, status)
      ),
    [sortBy, workspaceStatuses]
  )

  const moveWorktreesToStatusAtIndex = useCallback(
    (requestedDrop: WorktreeStatusDropAtIndexArgs) =>
      runCommand((module) =>
        module.moveWorktreesToStatusAtIndex({ workspaceStatuses, sortBy }, requestedDrop)
      ),
    [sortBy, workspaceStatuses]
  )

  const pinWorktrees = useCallback(
    (worktreeIds: readonly string[], draggedCopies?: DraggedWorktreeCopies) =>
      runCommand((module) => module.pinWorktrees(worktreeIds, draggedCopies)),
    []
  )

  const pinWorktree = useCallback(
    (worktreeId: string) => pinWorktrees([worktreeId]),
    [pinWorktrees]
  )

  const reorderWorktrees = useCallback(
    (reorderArgs: WorktreeReorderArgs) =>
      runCommand((module) => module.reorderWorktrees({ workspaceStatuses, sortBy }, reorderArgs)),
    [sortBy, workspaceStatuses]
  )

  // Asked on every drag move; rows exist before any drag, so the commands have loaded by then.
  const shouldShowWorkspaceBoardDropIndicator = useCallback(
    (
      worktreeIds: readonly string[],
      status: WorkspaceStatus,
      draggedCopies?: DraggedWorktreeCopies
    ) =>
      loadedCommands?.shouldShowWorkspaceBoardDropIndicator(
        { workspaceStatuses, sortBy },
        worktreeIds,
        status,
        draggedCopies
      ) ?? false,
    [sortBy, workspaceStatuses]
  )

  const dropWorktreesOnWorkspaceBoard = useCallback(
    (dropArgs: WorktreeStatusDropAtIndexArgs) =>
      runCommand((module) =>
        module.dropWorktreesOnWorkspaceBoard({ workspaceStatuses, sortBy }, dropArgs)
      ),
    [sortBy, workspaceStatuses]
  )

  return {
    moveWorktreeToStatus,
    moveWorktreesToStatus,
    moveWorktreesToStatusAtIndex,
    pinWorktree,
    pinWorktrees,
    reorderWorktrees,
    shouldShowWorkspaceBoardDropIndicator,
    dropWorktreesOnWorkspaceBoard
  }
}
