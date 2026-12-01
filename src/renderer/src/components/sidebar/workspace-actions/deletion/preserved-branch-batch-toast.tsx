import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { mapWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { Button } from '../../../ui/button'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import type { PreservedBranchForceDeleteFailure } from '../../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import type { ForceDeleteWorktreeBranchResult } from '../../../../../../shared/worktree/create-types'
import { PreservedBranchFailureRows } from './preserved-branch-failure-rows'

const BRANCH_REPO_DELETE_CONCURRENCY = 4

export type ActionablePreservedBranch = PreservedBranchCleanup & { expectedHead: string }

type PreservedBranchDeleteResult = {
  branch: ActionablePreservedBranch
  result: ({ ok: true } & ForceDeleteWorktreeBranchResult) | PreservedBranchForceDeleteFailure
}

let batchRunSequence = 0

function PreservedBranchBatchToastBody({
  branches,
  onReview
}: {
  branches: readonly PreservedBranchCleanup[]
  onReview: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const actionableCount = branches.filter((branch) => branch.expectedHead).length
  return (
    <div className="flex w-full flex-col gap-3">
      <p className="min-w-0 break-words text-sm leading-5 text-popover-foreground/80">
        {t(
          'auto.components.sidebar.preserved.branch.batch.toast.a3cdd9d9e6',
          'Git kept {{count}} local branches because they may contain unmerged commits. Kept branches do not retain workspace folders; their commits remain in the repository. Orca may continue freeing workspace disk space in the background.',
          {
            count: branches.length,
            defaultValue_one:
              'Git kept {{count}} local branch because it may contain unmerged commits. Kept branches do not retain workspace folders; their commits remain in the repository. Orca may continue freeing workspace disk space in the background.'
          }
        )}
      </p>
      {actionableCount > 0 ? (
        <Button type="button" variant="destructive" size="sm" className="w-full" onClick={onReview}>
          <Trash2 className="size-3.5" />
          {t(
            'auto.components.sidebar.preserved.branch.batch.toast.6310412304',
            'Review {{count}} Branches',
            { count: actionableCount, defaultValue_one: 'Review {{count}} Branch' }
          )}
        </Button>
      ) : null}
    </div>
  )
}

export function showPreservedBranchBatchToast(
  workspaceCount: number,
  branches: readonly PreservedBranchCleanup[]
): void {
  if (branches.length === 0) {
    return
  }
  const actionableCount = branches.filter((branch) => branch.expectedHead).length
  const toastId = `preserved-branch-batch:${branches[0].worktreeId}:${branches.length}`
  const removedWorkspaces = translate(
    'auto.components.sidebar.preserved.branch.batch.toast.cea24c2b7d',
    '{{count}} workspaces removed',
    { count: workspaceCount, defaultValue_one: '{{count}} workspace removed' }
  )
  const keptBranches = translate(
    'auto.components.sidebar.preserved.branch.batch.toast.0e0379f24a',
    '{{count}} branches kept',
    { count: branches.length, defaultValue_one: '{{count}} branch kept' }
  )
  const onReview = (): void => {
    useAppStore.getState().openModal('preserved-branch-review', { branches })
    toast.dismiss(toastId)
  }

  toast.warning(
    translate(
      'auto.components.sidebar.preserved.branch.batch.toast.4cf75caab7',
      '{{value0}}, {{value1}}',
      { value0: removedWorkspaces, value1: keptBranches }
    ),
    {
      id: toastId,
      description: <PreservedBranchBatchToastBody branches={branches} onReview={onReview} />,
      dismissible: true,
      ...(actionableCount > 0 ? { duration: Infinity } : {})
    }
  )
}

export async function forceDeletePreservedBranchBatch(
  branches: readonly ActionablePreservedBranch[]
): Promise<void> {
  if (branches.length === 0) {
    return
  }
  // Fresh per run: Sonner merges same-id updates, so a reused id kept stale rows and a live Retry.
  const progressToastId = `force-delete-branch-batch:${++batchRunSequence}`
  toast.loading(
    translate(
      'auto.components.sidebar.preserved.branch.batch.toast.e61d78054f',
      'Deleting local branches: {{value0}}',
      { value0: branches.length }
    ),
    { id: progressToastId }
  )
  const branchesByRepo = new Map<string, ActionablePreservedBranch[]>()
  for (const branch of branches) {
    const repoId = getRepoIdFromWorktreeId(branch.worktreeId)
    const repoBranches = branchesByRepo.get(repoId)
    if (repoBranches) {
      repoBranches.push(branch)
    } else {
      branchesByRepo.set(repoId, [branch])
    }
  }
  const groupResults = await mapWithConcurrency(
    [...branchesByRepo.values()],
    BRANCH_REPO_DELETE_CONCURRENCY,
    async (repoBranches) => {
      const results: PreservedBranchDeleteResult[] = []
      for (const branch of repoBranches) {
        results.push({
          branch,
          result: await useAppStore
            .getState()
            .forceDeletePreservedBranch(branch.worktreeId, branch.branchName, branch.expectedHead, {
              suppressToast: true,
              ...(branch.hostId ? { hostId: branch.hostId } : {}),
              ...(branch.runtimeEnvironmentId
                ? { runtimeEnvironmentId: branch.runtimeEnvironmentId }
                : {})
            })
        })
      }
      return results
    }
  )
  const results = groupResults.flat()
  const failures = results.flatMap(({ branch, result }) =>
    result.ok ? [] : [{ branch, failure: result }]
  )
  if (failures.length === 0) {
    toast.success(
      translate(
        'auto.components.sidebar.preserved.branch.batch.toast.1e1a5f6763',
        'Local branches deleted: {{value0}}',
        { value0: branches.length }
      ),
      { id: progressToastId }
    )
    return
  }
  const deletedCount = branches.length - failures.length
  // Every failure, including rows hidden past the display cap.
  const failedBranches = failures.map(({ branch }) => branch)
  let retryStarted = false
  toast.error(
    deletedCount === 0
      ? translate(
          'workspaceDeletion.branchRefusal.batchNoneDeleted',
          "Couldn't delete {{count}} branches",
          { count: failures.length, defaultValue_one: "Couldn't delete {{count}} branch" }
        )
      : translate(
          'auto.components.sidebar.preserved.branch.batch.toast.43d9395605',
          '{{value0}} deleted, {{value1}} not deleted',
          { value0: deletedCount, value1: failures.length }
        ),
    {
      id: progressToastId,
      description: (
        <div className="flex w-full flex-col gap-3">
          <PreservedBranchFailureRows
            failures={failures.map(({ branch, failure }) => ({
              branchName: branch.branchName,
              failure
            }))}
          />
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full"
            onClick={() => {
              // Sonner keeps the button clickable during its exit animation.
              if (retryStarted) {
                return
              }
              retryStarted = true
              toast.dismiss(progressToastId)
              void forceDeletePreservedBranchBatch(failedBranches)
            }}
          >
            <Trash2 className="size-3.5" />
            {translate(
              'auto.components.sidebar.preserved.branch.batch.toast.d42f1f14e0',
              'Retry {{count}} Branches',
              { count: failedBranches.length, defaultValue_one: 'Retry {{count}} Branch' }
            )}
          </Button>
        </div>
      ),
      duration: Infinity,
      dismissible: true
    }
  )
}
