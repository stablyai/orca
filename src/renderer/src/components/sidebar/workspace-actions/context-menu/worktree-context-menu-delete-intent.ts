import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { deleteFolderWorkspaceUnlessUnsaved } from '../deletion/folder-workspace-delete'
import { requestThreadDelete, type ThreadDeleteTarget } from '../deletion/thread-workspace-delete'
import {
  toWorktreeDeleteIdentities,
  type WorktreeDeleteIdentity,
  type WorktreeDeleteSource
} from '../deletion/worktree-delete-request'
import type * as DeleteWorktreeFlowModule from '../deletion/delete-worktree-flow'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type WorktreeContextMenuDeleteIntent =
  | { kind: 'worktree'; worktree: WorktreeDeleteIdentity }
  | { kind: 'batch'; worktrees: readonly WorktreeDeleteIdentity[] }
  | { kind: 'threads'; targets: readonly ThreadDeleteTarget[] }
  | { kind: 'folder'; folderWorkspaceId: string; executionHostId?: ExecutionHostId }

export function createWorktreeContextMenuDeleteIntent(args: {
  worktree: WorktreeDeleteSource
  batchDeleteWorktrees: readonly WorktreeDeleteSource[]
  isMultiContext: boolean
  folderWorkspaceId?: string
}): WorktreeContextMenuDeleteIntent {
  if (args.isMultiContext && args.batchDeleteWorktrees.length === 1) {
    const [worktree] = toWorktreeDeleteIdentities(args.batchDeleteWorktrees)
    return { kind: 'worktree', worktree }
  }
  if (args.isMultiContext) {
    return {
      kind: 'batch',
      worktrees: toWorktreeDeleteIdentities(args.batchDeleteWorktrees)
    }
  }
  if (args.folderWorkspaceId) {
    return {
      kind: 'folder',
      folderWorkspaceId: args.folderWorkspaceId,
      ...(args.worktree.hostId ? { executionHostId: args.worktree.hostId } : {})
    }
  }
  const [worktree] = toWorktreeDeleteIdentities([args.worktree])
  return { kind: 'worktree', worktree }
}

type DeleteWorktreeFlow = typeof DeleteWorktreeFlowModule
let deleteWorktreeFlow: DeleteWorktreeFlow | null = null

// The Git delete funnel loads on first delete; once loaded, dispatch stays synchronous.
function withDeleteWorktreeFlow(run: (flow: DeleteWorktreeFlow) => void): Promise<void> {
  if (deleteWorktreeFlow) {
    run(deleteWorktreeFlow)
    return Promise.resolve()
  }
  return loadChunkWithRetry(() => import('../deletion/delete-worktree-flow'), {
    reloadKey: 'delete-worktree-flow'
  }).then((flow) => {
    deleteWorktreeFlow = flow
    run(flow)
  })
}

function dispatchWorktreeContextMenuDeleteIntent(
  intent: WorktreeContextMenuDeleteIntent
): Promise<void> {
  if (intent.kind === 'threads') {
    void requestThreadDelete(intent.targets)
    return Promise.resolve()
  }
  if (intent.kind === 'batch') {
    return withDeleteWorktreeFlow((flow) => flow.runWorktreeBatchDelete(intent.worktrees))
  }
  if (intent.kind === 'worktree') {
    return withDeleteWorktreeFlow((flow) =>
      flow.runWorktreeDelete(intent.worktree.id, {
        expectedIdentity: intent.worktree,
        ...(intent.worktree.hostId ? { expectedHostId: intent.worktree.hostId } : {})
      })
    )
  }
  void deleteFolderWorkspaceUnlessUnsaved(
    useAppStore.getState,
    intent.folderWorkspaceId,
    intent.executionHostId
  )
  return Promise.resolve()
}

export function runWorktreeContextMenuDeleteIntent(
  intent: WorktreeContextMenuDeleteIntent,
  onDispatched?: () => void
): void {
  dispatchWorktreeContextMenuDeleteIntent(intent).then(onDispatched, (error: unknown) => {
    console.error('[worktree-delete] failed to start delete:', error)
    toast.error(translate('sidebar.workspaceDelete.startFailed', "Couldn't start the delete"), {
      description: translate(
        'sidebar.workspaceDelete.startFailedDetail',
        'Nothing was deleted. Try again.'
      )
    })
  })
}

export function deferWorktreeContextMenuDeleteIntent(
  intent: WorktreeContextMenuDeleteIntent,
  onDispatched?: () => void,
  defer: (callback: () => void) => void = (callback) => window.setTimeout(callback, 0)
): void {
  defer(() => runWorktreeContextMenuDeleteIntent(intent, onDispatched))
}
