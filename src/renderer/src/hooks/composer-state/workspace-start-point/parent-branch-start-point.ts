import { useEffect } from 'react'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { deriveLegacyLocalBranchName } from '../../../../../shared/worktree/base-refs/base-ref-search-result'
import type { ComposerModel } from '../composer-model'

type ParentBranchStartPointInput = Pick<
  ComposerModel,
  'initialBaseBranch' | 'initialBaseBranchStartPoint' | 'selectedRepo' | 'setBaseBranch'
>

/** A local default branch can lag its remote, so a parent on it keeps the project default. */
export function useParentBranchStartPoint({
  initialBaseBranch,
  initialBaseBranchStartPoint,
  selectedRepo,
  setBaseBranch
}: ParentBranchStartPointInput): void {
  const parentBranch =
    initialBaseBranchStartPoint === 'parent-branch' ? initialBaseBranch : undefined
  const repoId = selectedRepo?.id
  const repoHostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : undefined
  const pinnedBase = selectedRepo?.worktreeBaseRef

  useEffect(() => {
    if (!parentBranch || !repoId || !repoHostId) {
      return
    }
    let stale = false
    const yieldToProjectDefault = (defaultBase: string | null): void => {
      if (
        !stale &&
        defaultBase &&
        `refs/heads/${deriveLegacyLocalBranchName(defaultBase)}` === parentBranch
      ) {
        setBaseBranch((current) => (current === parentBranch ? undefined : current))
      }
    }
    if (pinnedBase) {
      yieldToProjectDefault(pinnedBase)
    } else {
      void getRuntimeRepoBaseRefDefault(repoHostId, repoId)
        .then(({ defaultBaseRef }) => yieldToProjectDefault(defaultBaseRef))
        // An unknown default keeps the parent's branch, which the picker shows.
        .catch(() => {})
    }
    return () => {
      stale = true
    }
  }, [parentBranch, pinnedBase, repoHostId, repoId, setBaseBranch])
}
