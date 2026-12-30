import type { GitBranchCompareResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { getRuntimeGitBranchCompareNotingWslRefusal } from './wsl-status-refusals'

/** The review's base while it replaces a saved or default base, which stands in until the ref exists locally. */
export type ReviewCompareBase = {
  ref: string
  standInRef: string
  setMissing: (missing: boolean) => void
}

export async function readSourceControlBranchCompare(
  context: Parameters<typeof getRuntimeGitBranchCompareNotingWslRefusal>[0],
  compareBaseRef: string,
  reviewBase: ReviewCompareBase | null,
  kind: 'immediate' | 'interval'
): Promise<GitBranchCompareResult> {
  const read = (baseRef: string) =>
    getRuntimeGitBranchCompareNotingWslRefusal(
      context,
      baseRef,
      kind === 'interval' ? 'background' : 'interactive'
    )
  // Polls stay on the stand-in; other refreshes look for the review's base again, as a fetch may have added it.
  if (!reviewBase || (kind === 'interval' && compareBaseRef !== reviewBase.ref)) {
    return read(compareBaseRef)
  }
  const result = await read(reviewBase.ref)
  const missing = result.summary.status === 'invalid-base'
  reviewBase.setMissing(missing)
  return missing ? read(reviewBase.standInRef) : result
}
