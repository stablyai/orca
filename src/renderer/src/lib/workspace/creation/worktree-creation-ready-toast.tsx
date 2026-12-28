import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { resolveIndexedWorktreeOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import type { Worktree } from '../../../../../shared/worktree/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  pendingCreationOpensNativeChat,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'

/** Announces a non-chat create that finished after the user left its creation surface, instead of pulling them to it. */
export function showWorktreeCreationReadyToast(
  ...args: Parameters<typeof createWorktreeCreationReadyToast>
): void {
  try {
    createWorktreeCreationReadyToast(...args)
  } catch (error) {
    console.error('worktree create: ready toast failed', args[0].id, error)
  }
}

function createWorktreeCreationReadyToast(
  worktree: Pick<Worktree, 'id' | 'repoId' | 'displayName' | 'branch' | 'path' | 'hostId'>,
  creationHostId: ExecutionHostId | undefined,
  creationId: string,
  request: WorktreeCreationRequest
): void {
  const pending = useAppStore.getState().pendingWorktreeCreations[creationId]
  // Chat UI creations already accept the user's messages while pending, so skip the ready toast.
  if (!pending || pendingCreationOpensNativeChat({ phase: pending.phase, request })) {
    return
  }
  const repo = getIndexedRepoMap(useAppStore.getState().repos).get(worktree.repoId)
  // Why: a folder repo's workspace is not a git worktree, so its title and button say workspace.
  showWorkspaceReadyToast(worktree, creationHostId, repo !== undefined && isFolderRepo(repo))
}

/** Offers the way to a workspace that was finished while the user was elsewhere. */
export function showWorkspaceReadyToast(
  worktree: Pick<Worktree, 'id' | 'displayName' | 'branch' | 'path' | 'hostId'>,
  creationHostId: ExecutionHostId | undefined,
  isFolder: boolean
): void {
  const owner = resolveIndexedWorktreeOwner(
    selectWorktreesByRepo(useAppStore.getState()),
    worktree.id
  )
  const ownerHostId = creationHostId ?? (owner.kind === 'resolved' ? owner.owner.hostId : undefined)
  const executionHostId =
    owner.kind === 'ambiguous' && creationHostId === undefined
      ? null
      : (worktree.hostId ?? ownerHostId)
  const isViewingWorktree = (state: ReturnType<typeof useAppStore.getState>): boolean =>
    state.activeView === 'terminal' &&
    state.activePendingCreationId === null &&
    state.activeWorktreeId !== null &&
    worktreeIdsEqual(state.activeWorktreeId, worktree.id) &&
    executionHostId !== null &&
    (executionHostId === undefined ||
      // Owner rows only: the Active Server setting never says which host's workspace is open.
      (state.activeWorkspaceExecutionHostId ??
        getResolvedExecutionHostIdForWorktree(state, state.activeWorktreeId)) === executionHostId)
  if (isViewingWorktree(useAppStore.getState())) {
    return
  }

  const name = resolveWorktreeDisplayName(worktree)
  const title = isFolder
    ? translate(
        'components.workspace.creation.workspaceReadyToast',
        'Workspace {{name}} is ready',
        {
          name
        }
      )
    : translate('components.workspace.creation.worktreeReadyToast', 'Worktree {{name}} is ready', {
        name
      })
  let retired = false
  const retire = (): void => {
    retired = true
    unsubscribe()
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (isViewingWorktree(state)) {
      // Navigation can change the view before replacing the remembered workspace.
      queueMicrotask(() => {
        if (!retired && isViewingWorktree(useAppStore.getState())) {
          retire()
          toast.dismiss(toastId)
        }
      })
    }
  })
  const toastId = toast.success(title, {
    // Keep the way back until the user opens the workspace or dismisses the toast.
    duration: Infinity,
    onDismiss: retire,
    onAutoClose: retire,
    action: workspaceNavigationToastAction({
      workspaceId: worktree.id,
      executionHostId: executionHostId ?? undefined,
      isFolder,
      onNavigate: retire
    })
  })
}
