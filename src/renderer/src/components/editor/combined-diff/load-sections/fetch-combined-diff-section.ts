import {
  getRuntimeGitBranchDiff,
  getRuntimeGitCommitDiff,
  getRuntimeGitDiff
} from '@/runtime/source-control/git/runtime-git-diff-client'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type {
  GitBranchChangeEntry,
  GitDiffResult
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { stagedRenameSource } from '../../../../../../shared/git/status/git-status-staged-rename-source'
import { acquireCombinedDiffSectionOperation } from './combined-diff-section-connection'
import { withDiffSectionLoadTimeout } from './combined-diff-section-load-timeout'
import type { GitDiffEncodingOptions } from '../../../../../../shared/git/diff/git-diff-encoding'

export function fetchCombinedDiffSection({
  branchCompare,
  commitCompare,
  entry,
  file,
  isAllMode,
  isBranchMode,
  isCommitMode,
  encoding,
  operation = acquireCombinedDiffSectionOperation(file, entry.path)
}: {
  branchCompare: NonNullable<OpenFile['branchCompare']> | null
  commitCompare: NonNullable<OpenFile['commitCompare']> | null
  entry: GitStatusEntry | GitBranchChangeEntry
  file: OpenFile
  isAllMode: boolean
  isBranchMode: boolean
  isCommitMode: boolean
  encoding?: GitDiffEncodingOptions
  operation?: ReturnType<typeof acquireCombinedDiffSectionOperation>
}): Promise<{
  result: GitDiffResult
  operation: ReturnType<typeof acquireCombinedDiffSectionOperation>
}> {
  const readOptions = encoding ? { encoding } : undefined
  const retainResult = async (result: Promise<GitDiffResult>) => {
    const value = await result
    operation.assertCurrent()
    return { result: value, operation }
  }
  if ((isBranchMode || (isAllMode && !('area' in entry))) && branchCompare) {
    return retainResult(
      withDiffSectionLoadTimeout(
        getRuntimeGitBranchDiff(
          operation.context,
          {
            compare: {
              baseRef: branchCompare.baseRef,
              baseOid: branchCompare.baseOid!,
              headOid: branchCompare.headOid!,
              mergeBase: branchCompare.mergeBase!
            },
            filePath: entry.path,
            oldPath: entry.oldPath
          },
          readOptions
        )
      )
    )
  }
  if (isCommitMode && commitCompare) {
    return retainResult(
      withDiffSectionLoadTimeout(
        getRuntimeGitCommitDiff(
          operation.context,
          {
            commitOid: commitCompare.commitOid,
            parentOid: commitCompare.parentOid,
            filePath: entry.path,
            oldPath: entry.oldPath,
            repoSubpath: commitCompare.repoSubpath
          },
          readOptions
        )
      )
    )
  }
  const stagedOldPath = 'area' in entry ? stagedRenameSource(entry) : undefined
  return retainResult(
    withDiffSectionLoadTimeout(
      getRuntimeGitDiff(
        operation.context,
        {
          filePath: entry.path,
          staged: 'area' in entry && entry.area === 'staged',
          ...(stagedOldPath === undefined ? {} : { oldPath: stagedOldPath })
        },
        readOptions
      )
    )
  )
}
