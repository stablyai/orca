import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { deleteRuntimeGitUpstreamBranch } from '@/runtime/source-control/git/runtime-git-upstream-branch-delete'
import {
  resolveGitOperationTarget,
  UNRESOLVED_GIT_HOST_ERROR
} from '@/store/slices/editor/git/git-operation-target'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { Worktree } from '../../../../../../shared/worktree/types'

async function deleteMergedBranch(args: {
  worktree: Pick<Worktree, 'id' | 'path'>
  connectionId: string | undefined
  localBranch: string
  baseBranch: string | undefined
}): Promise<boolean> {
  const { worktree, connectionId, localBranch, baseBranch } = args
  try {
    const runtimeTarget = resolveGitOperationTarget(useAppStore.getState(), worktree.id)
    const result = await deleteRuntimeGitUpstreamBranch(
      { target: runtimeTarget, worktreeId: worktree.id, worktreePath: worktree.path, connectionId },
      { localBranch, ...(baseBranch ? { baseBranch } : {}) }
    )
    const branch = `${result.remoteName}/${result.branchName}`
    toast.success(
      result.status === 'deleted'
        ? translate(
            'auto.components.right.sidebar.HostedReviewActions.branchDeletedToast',
            'Deleted {{branch}}',
            { branch }
          )
        : translate(
            'auto.components.right.sidebar.HostedReviewActions.branchAlreadyDeletedToast',
            '{{branch}} was already deleted',
            { branch }
          )
    )
    void useAppStore
      .getState()
      .fetchUpstreamStatus(worktree.id, worktree.path, connectionId, undefined, { runtimeTarget })
      .catch(() => undefined)
    return true
  } catch (error) {
    if (error instanceof Error && error.message === UNRESOLVED_GIT_HOST_ERROR) {
      return false
    }
    toast.error(
      extractIpcErrorMessage(
        error,
        translate(
          'auto.components.right.sidebar.HostedReviewActions.deleteBranchFailed',
          'Failed to delete the remote branch'
        )
      )
    )
    return false
  }
}

export function useDeleteMergedBranch({
  connectionId,
  worktree,
  baseBranch
}: {
  connectionId: string | null | undefined
  worktree: Pick<Worktree, 'id' | 'path' | 'branch'>
  baseBranch?: string
}): { deletingBranch: boolean; branchDeleted: boolean; handleDeleteBranch: () => Promise<void> } {
  const confirm = useConfirmationDialog()
  const [deletingBranch, setDeletingBranch] = useState(false)
  const upstreamName = useAppStoreKey(
    'remoteStatusesByWorktree',
    (statuses) => statuses[worktree.id]?.upstreamName
  )
  const localBranch = worktree.branch.replace(/^refs\/heads\//, '')
  // Why: the Checks panel stays mounted across worktree and branch switches, and a worktree id
  // does not include its branch, so keep both the worktree and the branch that was deleted.
  const [deletedBranch, setDeletedBranch] = useState<{ worktreeId: string; branch: string } | null>(
    null
  )
  const branchDeleted =
    deletedBranch?.worktreeId === worktree.id && deletedBranch.branch === localBranch

  const handleDeleteBranch = useCallback(async () => {
    if (deletingBranch || !localBranch) {
      return
    }
    const confirmed = await confirm({
      title: translate(
        'auto.components.right.sidebar.HostedReviewActions.deleteBranchConfirmTitle',
        'Delete remote branch?'
      ),
      description: translate(
        'auto.components.right.sidebar.HostedReviewActions.deleteBranchConfirmDescription',
        'This deletes {{branch}} on the remote. Your local branch and files do not change.',
        { branch: upstreamName ?? localBranch }
      ),
      confirmLabel: translate(
        'auto.components.right.sidebar.HostedReviewActions.deleteBranch',
        'Delete Branch'
      ),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    setDeletingBranch(true)
    const deleted = await deleteMergedBranch({
      worktree,
      connectionId: connectionId ?? undefined,
      localBranch,
      baseBranch
    })
    setDeletingBranch(false)
    if (deleted) {
      setDeletedBranch({ worktreeId: worktree.id, branch: localBranch })
    }
  }, [baseBranch, confirm, connectionId, deletingBranch, localBranch, upstreamName, worktree])

  return { deletingBranch, branchDeleted, handleDeleteBranch }
}
