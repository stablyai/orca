import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { GitBranchCompareResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { getBranchCompare } from '../../../git/source-control/comparisons/branch-compare'

export async function readMemberComparison(
  root: string,
  baseRef: string
): Promise<GitBranchCompareResult | null> {
  // A missing base must never take down working tree status or commit review.
  const wslDistro = parseWslUncPath(root)?.distro
  const comparison = await getBranchCompare(root, baseRef, { wslDistro }).catch(() => null)
  return comparison?.summary.status === 'ready' ? comparison : null
}
