import { useEffect, useMemo, useRef, useState } from 'react'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { useTranslate } from '@/i18n/use-translate'
import type { PreservedBranchCleanup } from '../../../../../../shared/git/branches/preserved-branch-cleanup'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { preservedBranchCleanupKey } from '../../../../../../shared/git/branches/preserved-branch-cleanup'

type ActionablePreservedBranch = PreservedBranchCleanup & { expectedHead: string }

const MIDDLE_TRUNCATE_MIN_LENGTH = 14
const MIDDLE_TRUNCATE_TAIL_LENGTH = 8

function selectionKey(branch: PreservedBranchCleanup): string {
  return preservedBranchCleanupKey(branch)
}

export function splitBranchNameForMiddleTruncation(branchName: string): {
  start: string
  end: string
} {
  if (branchName.length <= MIDDLE_TRUNCATE_MIN_LENGTH) {
    return { start: branchName, end: '' }
  }
  return {
    start: branchName.slice(0, -MIDDLE_TRUNCATE_TAIL_LENGTH),
    end: branchName.slice(-MIDDLE_TRUNCATE_TAIL_LENGTH)
  }
}

export function formatPreservedBranchMeta(
  repoLabel: string,
  branchName: string,
  expectedHead?: string
): string {
  if (!expectedHead) {
    return repoLabel
  }
  const shortSha = expectedHead.slice(0, 7)
  if (shortSha && branchName.endsWith(shortSha)) {
    return repoLabel
  }
  return `${repoLabel} · ${shortSha}`
}

export function PreservedBranchBatchReviewDialog({
  branches,
  open,
  onOpenChange,
  onForceDelete
}: {
  branches: readonly PreservedBranchCleanup[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onForceDelete: (branches: readonly ActionablePreservedBranch[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const repoDisplayNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const repo of repos ?? []) {
      map.set(repo.id, repo.displayName)
    }
    return map
  }, [repos])

  const actionableBranches = useMemo(
    () =>
      branches.filter((branch): branch is ActionablePreservedBranch =>
        Boolean(branch.expectedHead)
      ),
    [branches]
  )
  const actionableKeys = useMemo(
    () => actionableBranches.map((branch) => selectionKey(branch)),
    [actionableBranches]
  )
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        actionableBranches.filter((branch) => branch.reason !== 'unverified').map(selectionKey)
      )
  )
  const selectedBranches = actionableBranches.filter((branch) =>
    selectedKeys.has(selectionKey(branch))
  )
  const allSelected =
    actionableBranches.length > 0 && selectedBranches.length === actionableBranches.length
  const someSelected = selectedBranches.length > 0 && !allSelected
  const showSelectAll = branches.length > 1

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [scrollEdges, setScrollEdges] = useState({ top: false, bottom: false })

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) {
      return
    }
    const syncEdges = (): void => {
      const top = scroller.scrollTop > 1
      const bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1
      setScrollEdges((prev) =>
        prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
      )
    }
    syncEdges()
    scroller.addEventListener('scroll', syncEdges, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', syncEdges)
    }
  }, [branches.length, open])

  const setBranchSelected = (branch: ActionablePreservedBranch, selected: boolean): void => {
    setSelectedKeys((current) => {
      const next = new Set(current)
      if (selected) {
        next.add(selectionKey(branch))
      } else {
        next.delete(selectionKey(branch))
      }
      return next
    })
  }

  const hasDefaultChecks = branches.some(
    (branch) => branch.reason === 'protected' || branch.reason === 'unverified'
  )
  const title = hasDefaultChecks
    ? t('workspaceDeletion.reviewKeptBranches', 'Review kept branches')
    : branches.length === 1
      ? t(
          'auto.components.sidebar.PreservedBranchBatchReviewDialog.deleteUnmergedBranchTitle',
          'Delete unmerged branch'
        )
      : t(
          'auto.components.sidebar.PreservedBranchBatchReviewDialog.deleteUnmergedBranchesTitle',
          'Delete unmerged branches'
        )

  const deleteLabel =
    selectedBranches.length > 0
      ? t(
          'auto.components.sidebar.PreservedBranchBatchReviewDialog.deleteCount',
          'Delete {{value0}}',
          {
            value0: selectedBranches.length
          }
        )
      : t('common.delete', 'Delete')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        surface="security"
        size="list"
        showCloseButton={false}
        className="sm:max-w-[460px]"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {actionableBranches.length > 0 ? (
            <DialogDescription>
              {hasDefaultChecks
                ? t(
                    'workspaceDeletion.reviewKeptBranchesWarning',
                    'Deleting a branch can discard unmerged commits.'
                  )
                : t(
                    'auto.components.sidebar.PreservedBranchBatchReviewDialog.unmergedCommitsLost',
                    'Unmerged commits will be lost.'
                  )}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div
          className={cn(
            'overflow-hidden rounded-[10px] bg-[color-mix(in_srgb,var(--muted)_42%,var(--card))] text-xs',
            scrollEdges.bottom && 'shadow-[inset_0_-1px_0_var(--border)]'
          )}
        >
          <div ref={scrollerRef} className="max-h-72 overflow-y-auto scrollbar-sleek p-1">
            {showSelectAll ? (
              <div
                className={cn(
                  'sticky -top-1 z-10 -mx-1 -mt-1 mb-0.5 flex h-8.5 items-center justify-between gap-3 border-b border-transparent bg-[color-mix(in_srgb,var(--muted)_42%,var(--card))] px-2.5 transition-colors',
                  scrollEdges.top && 'border-border'
                )}
              >
                <label
                  htmlFor="preserved-branch-select-all"
                  className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-foreground select-none"
                >
                  <Checkbox
                    id="preserved-branch-select-all"
                    checked={someSelected ? 'indeterminate' : allSelected}
                    disabled={actionableBranches.length === 0}
                    onCheckedChange={(checked) =>
                      setSelectedKeys(checked === true ? new Set(actionableKeys) : new Set())
                    }
                  />
                  {t(
                    'auto.components.sidebar.PreservedBranchBatchReviewDialog.38c947f7c5',
                    'Select all'
                  )}
                </label>
                <span className="text-2xs tabular-nums text-muted-foreground">
                  {t(
                    'auto.components.sidebar.PreservedBranchBatchReviewDialog.selectedCount',
                    '{{value0}} selected',
                    { value0: selectedBranches.length }
                  )}
                </span>
              </div>
            ) : null}

            <ul className="flex flex-col gap-0.5">
              {branches.map((branch, index) => {
                const actionableBranch = branch.expectedHead
                  ? (branch as ActionablePreservedBranch)
                  : null
                const status =
                  branch.reason === 'protected'
                    ? t('workspaceDeletion.protectedBranchLabel', 'Protected')
                    : branch.reason === 'unverified'
                      ? t('workspaceDeletion.unverifiedBranchLabel', 'Default unknown')
                      : !actionableBranch
                        ? t(
                            'auto.components.sidebar.PreservedBranchBatchReviewDialog.676db406fd',
                            'Head unavailable'
                          )
                        : null
                const branchKey = selectionKey(branch)
                const checkboxId = `preserved-branch-${index}`
                const repoId = getRepoIdFromWorktreeId(branch.worktreeId)
                const repoLabel = repoDisplayNames.get(repoId) || repoId
                const { start, end } = splitBranchNameForMiddleTruncation(branch.branchName)
                const meta = formatPreservedBranchMeta(
                  repoLabel,
                  branch.branchName,
                  branch.expectedHead
                )

                return (
                  <li
                    key={branchKey}
                    className={cn(
                      'grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-md px-1.5 py-1.5 transition-colors',
                      actionableBranch ? 'hover:bg-foreground/[0.055]' : 'cursor-not-allowed'
                    )}
                  >
                    <Checkbox
                      id={checkboxId}
                      checked={actionableBranch ? selectedKeys.has(branchKey) : false}
                      disabled={!actionableBranch}
                      onCheckedChange={(checked) => {
                        if (actionableBranch) {
                          setBranchSelected(actionableBranch, checked === true)
                        }
                      }}
                    />
                    <label
                      htmlFor={checkboxId}
                      className={cn(
                        'block min-w-0 leading-snug',
                        actionableBranch ? 'cursor-pointer' : 'cursor-not-allowed opacity-55'
                      )}
                    >
                      <span
                        title={branch.branchName}
                        className="flex min-w-0 font-mono text-[12.5px] font-medium text-foreground"
                      >
                        <span className="min-w-0 truncate">{start}</span>
                        {end ? <span className="shrink-0">{end}</span> : null}
                      </span>
                      <span className="mt-0.5 block truncate text-2xs font-normal text-muted-foreground">
                        {meta}
                      </span>
                    </label>
                    {status ? (
                      <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap text-muted-foreground">
                        {status}
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('auto.components.sidebar.PreservedBranchBatchReviewDialog.285e1e4882', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={selectedBranches.length === 0}
            onClick={() => onForceDelete(selectedBranches)}
          >
            <span className="tabular-nums">{deleteLabel}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
