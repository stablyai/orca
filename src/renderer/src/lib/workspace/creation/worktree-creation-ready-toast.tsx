import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { workspaceNavigationToastAction } from '@/lib/workspace/activation/workspace-navigation-toast-action'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { resolveIndexedWorktreeOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { withRepoHostOwnership } from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { isOrcaCloudExecutionHostId } from '@/lib/orca-cloud/orca-cloud-environment-id'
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

type ReadyToastWorktree = Pick<
  Worktree,
  'id' | 'repoId' | 'displayName' | 'branch' | 'path' | 'hostId'
>

function createWorktreeCreationReadyToast(
  worktree: ReadyToastWorktree,
  creationHostId: ExecutionHostId | undefined,
  creationId: string,
  request: WorktreeCreationRequest
): void {
  const pending = useAppStore.getState().pendingWorktreeCreations[creationId]
  // Chat UI creations already accept the user's messages while pending, so skip the ready toast.
  if (!pending || pendingCreationOpensNativeChat({ phase: pending.phase, request })) {
    return
  }
  createWorkspaceReadyToast(worktree, creationHostId)
}

/** Other work that lands a workspace here (a cloud move) words the same toast its own way. */
type ReadyToastCopy = { title?: string; description?: string; actionLabel?: string }

/** The same ready toast for a workspace that arrived without a pending create (a cloud move). */
export function showWorkspaceReadyToast(
  worktree: ReadyToastWorktree,
  creationHostId?: ExecutionHostId,
  copy: ReadyToastCopy = {}
): void {
  try {
    createWorkspaceReadyToast(worktree, creationHostId, copy)
  } catch (error) {
    console.error('workspace ready toast failed', worktree.id, error)
  }
}

function createWorkspaceReadyToast(
  worktree: ReadyToastWorktree,
  creationHostId?: ExecutionHostId,
  copy: ReadyToastCopy = {}
): void {
  const owner = resolveIndexedWorktreeOwner(
    selectWorktreesByRepo(useAppStore.getState()),
    worktree.id
  )
  const ownerHostId = creationHostId ?? (owner.kind === 'resolved' ? owner.owner.hostId : undefined)
  // Paired create responses name the server's host; use the renderer's ownership projection.
  const executionHostId =
    owner.kind === 'ambiguous' && creationHostId === undefined
      ? null
      : ownerHostId
        ? (withRepoHostOwnership(worktree, ownerHostId).hostId ?? ownerHostId)
        : worktree.hostId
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
  const repo = getIndexedRepoMap(useAppStore.getState().repos).get(worktree.repoId)
  // Why: a folder repo's workspace is not a git worktree, so its title and button say workspace.
  // Orca Cloud: the glossary calls a cloud create a workspace too.
  const isFolder =
    (repo !== undefined && isFolderRepo(repo)) || isOrcaCloudExecutionHostId(executionHostId)
  const title = copy.title
    ? copy.title
    : isFolder
      ? translate(
          'components.workspace.creation.workspaceReadyToast',
          'Workspace {{name}} is ready',
          {
            name
          }
        )
      : translate(
          'components.workspace.creation.worktreeReadyToast',
          'Worktree {{name}} is ready',
          {
            name
          }
        )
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
    ...(copy.description ? { description: copy.description } : {}),
    onDismiss: retire,
    onAutoClose: retire,
    action: workspaceNavigationToastAction({
      workspaceId: worktree.id,
      executionHostId: executionHostId ?? undefined,
      isFolder,
      label: copy.actionLabel,
      onNavigate: retire
    })
  })
}
