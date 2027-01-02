import { X } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { wasVmDestroyed } from '@/runtime/ephemeral-vm/ephemeral-vm-runtime-cleanup'
import { Button } from '@/components/ui/button'
import {
  preservedBranchCleanupKey,
  type PreservedBranchCleanup
} from '#shared/git/branches/preserved-branch-cleanup'
import type { PreservedBranchForceDeleteFailure } from '#shared/git/branches/preserved-branch-force-delete-refusal'
import type { ForceDeleteWorktreeBranchResult } from '#shared/worktree/create-types'
import {
  PreservedBranchFailureList,
  type PreservedBranchFailureEntry
} from './preserved-branch-failure-rows'

const BRANCH_REPO_DELETE_CONCURRENCY = 4

export type ActionablePreservedBranch = PreservedBranchCleanup & { expectedHead: string }

type PreservedBranchDeleteResult = {
  branch: ActionablePreservedBranch
  result: ({ ok: true } & ForceDeleteWorktreeBranchResult) | PreservedBranchForceDeleteFailure
}

let batchRunSequence = 0

// A component, unlike the module translate(), so the persistent toast follows live language switches.
function PreservedBranchBatchFailureTitle({
  deletedCount,
  failedCount
}: {
  deletedCount: number
  failedCount: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {deletedCount === 0
        ? t(
            'workspaceDeletion.branchRefusal.batchNoneDeleted',
            "Couldn't delete {{count}} branches",
            {
              count: failedCount,
              defaultValue_one: "Couldn't delete {{count}} branch"
            }
          )
        : t(
            'auto.components.sidebar.preserved.branch.batch.toast.43d9395605',
            '{{value0}} deleted, {{value1}} not deleted',
            { value0: deletedCount, value1: failedCount }
          )}
    </>
  )
}

function PreservedBranchBatchToastCard({
  workspaceCount,
  branches,
  onReview,
  onDismiss
}: {
  workspaceCount: number
  branches: readonly PreservedBranchCleanup[]
  onReview: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const actionableCount = branches.filter((branch) => branch.expectedHead).length
  const removedWorkspaces = t(
    'auto.components.sidebar.preserved.branch.batch.toast.cea24c2b7d',
    '{{count}} workspaces removed',
    { count: workspaceCount, defaultValue_one: '{{count}} workspace removed' }
  )
  const branchesLine =
    actionableCount > 0
      ? t(
          'auto.components.sidebar.preserved.branch.batch.toast.branchesToReview',
          '{{count}} branches to review',
          { count: actionableCount, defaultValue_one: '{{count}} branch to review' }
        )
      : t(
          'auto.components.sidebar.preserved.branch.batch.toast.0e0379f24a',
          '{{count}} branches kept',
          { count: branches.length, defaultValue_one: '{{count}} branch kept' }
        )

  return (
    <div
      data-toast-card
      data-preserved-branch-batch-toast
      className="ml-auto w-[min(320px,calc(100vw-96px))] max-w-full rounded-lg border border-(--notice-border) bg-popover px-4 py-3.5 text-sm leading-5 text-popover-foreground shadow-notice"
    >
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          {workspaceCount > 0 && (
            <span className="block text-sm leading-5 font-normal text-popover-foreground/80 [overflow-wrap:anywhere]">
              {removedWorkspaces}
            </span>
          )}
          <span
            className={
              actionableCount > 0
                ? 'block text-sm leading-5 font-semibold text-popover-foreground [overflow-wrap:anywhere]'
                : 'block text-sm leading-5 font-normal text-popover-foreground [overflow-wrap:anywhere]'
            }
          >
            {branchesLine}
          </span>
        </div>
        {actionableCount > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={onReview}>
            {t('auto.components.sidebar.preserved.branch.batch.toast.review', 'Review')}
          </Button>
        ) : null}
        <button
          type="button"
          data-close-button
          aria-label={t('common.close', 'Close')}
          className="grid size-[22px] shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={onDismiss}
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

export function showPreservedBranchBatchToast(
  workspaceCount: number,
  preserved: readonly PreservedBranchCleanup[]
): void {
  // An earlier delete in the batch can keep a branch on a VM that a later one destroys.
  const branches = preserved.filter((branch) => !wasVmDestroyed(branch.hostId))
  if (branches.length === 0) {
    return
  }
  const actionableCount = branches.filter((branch) => branch.expectedHead).length
  const toastId = `preserved-branch-batch:${branches[0].worktreeId}:${branches.length}`
  const onReview = (): void => {
    useAppStore.getState().openModal('preserved-branch-review', { branches })
    toast.dismiss(toastId)
  }
  const onDismiss = (): void => {
    toast.dismiss(toastId)
  }

  toast.custom(
    () => (
      <PreservedBranchBatchToastCard
        workspaceCount={workspaceCount}
        branches={branches}
        onReview={onReview}
        onDismiss={onDismiss}
      />
    ),
    {
      id: toastId,
      closeButton: false,
      dismissible: true,
      unstyled: true,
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
              confirmation: branch,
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
  // Recovered or missing branches have a dedicated warning and no remaining retry target.
  const results = groupResults.flat().filter(({ result }) => result.ok || !result.recoveryReported)
  if (!results.length) {
    toast.dismiss(progressToastId)
    return
  }
  const failures = results.flatMap(({ branch, result }) =>
    result.ok ? [] : [{ branch, failure: result }]
  )
  if (failures.length === 0) {
    toast.success(
      translate(
        'auto.components.sidebar.preserved.branch.batch.toast.1e1a5f6763',
        'Local branches deleted: {{value0}}',
        { value0: results.length }
      ),
      { id: progressToastId }
    )
    return
  }
  const entries: PreservedBranchFailureEntry[] = failures.map(({ branch, failure }) => ({
    key: preservedBranchCleanupKey(branch),
    branchName: branch.branchName,
    failure
  }))
  // Every failure, including rows hidden past the display cap.
  const failedBranches = failures.map(({ branch }) => branch)
  let retryStarted = false
  const onRetry = (): void => {
    // Sonner keeps the button clickable during its exit animation.
    if (retryStarted) {
      return
    }
    retryStarted = true
    toast.dismiss(progressToastId)
    void forceDeletePreservedBranchBatch(failedBranches)
  }
  toast.error(
    <PreservedBranchBatchFailureTitle
      deletedCount={results.length - failures.length}
      failedCount={failures.length}
    />,
    {
      id: progressToastId,
      description: <PreservedBranchFailureList failures={entries} onRetry={onRetry} />,
      duration: Infinity,
      dismissible: true
    }
  )
}
