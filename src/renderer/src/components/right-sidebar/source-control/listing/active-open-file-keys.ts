import type {
  BranchCompareSnapshot,
  DiffSource
} from '../../../../../../shared/editor/views/editor-tab-view-types'
import type { GitBranchCompareSummary } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { getCompareVersion } from '@/store/slices/editor/git/git-status-reconciliation'
import { listedPathSpelling } from '../../../../../../shared/git/status/git-path-decoration'
import { SOURCE_CONTROL_AREAS } from '../../../../../../shared/source-control/listing/source-control-section-order'

const EMPTY_OPEN_ROW_KEYS: ReadonlySet<string> = new Set()

const SIGNATURE_SEPARATOR = '::'

const ROW_AREAS = [...SOURCE_CONTROL_AREAS, 'branch', 'submodule-index'] as const

/** Use a primitive diffSource::relativePath signature so selectors stay stable across unrelated store updates. */
export function buildActiveOpenFileSignature(
  diffSource: DiffSource | 'submodule-index' | undefined,
  relativePath: string,
  branchCompare?: BranchCompareSnapshot,
  branchSummary?: GitBranchCompareSummary | null,
  commitOid?: string,
  scopeCommitOid?: string | null
): string | null {
  // A commit scope lists only that commit's files, so only its own commit diffs match.
  const inCommitScope = Boolean(scopeCommitOid)
  if (
    inCommitScope !== (diffSource === 'commit') ||
    (inCommitScope && commitOid !== scopeCommitOid)
  ) {
    return null
  }
  if (
    diffSource === 'branch' &&
    (!branchCompare ||
      !branchSummary ||
      branchCompare.baseRef !== branchSummary.baseRef ||
      branchCompare.compareVersion !== getCompareVersion(branchSummary))
  ) {
    // A stale compare highlights no row, but its path still counts as open.
    return `stale-branch${SIGNATURE_SEPARATOR}${relativePath}`
  }
  return `${diffSource ?? 'edit'}${SIGNATURE_SEPARATOR}${relativePath}`
}

export function getActiveOpenFilePath(signature: string | null): string | null {
  const separatorIndex = signature?.indexOf(SIGNATURE_SEPARATOR) ?? -1
  return signature && separatorIndex !== -1
    ? signature.slice(separatorIndex + SIGNATURE_SEPARATOR.length)
    : null
}

/** Match diffs to their staging side; plain editors prefer working-tree rows with staged-only fallback. */
export function buildActiveOpenRowKeys(
  signature: string | null,
  availableRowKeys: Pick<ReadonlySet<string>, 'has'> | undefined,
  foldsUnicodeSpellings: () => boolean
): ReadonlySet<string> {
  if (!signature) {
    return EMPTY_OPEN_ROW_KEYS
  }

  const separatorIndex = signature.indexOf(SIGNATURE_SEPARATOR)
  if (separatorIndex === -1) {
    return EMPTY_OPEN_ROW_KEYS
  }

  const diffSource = signature.slice(0, separatorIndex)
  const openPath = signature.slice(separatorIndex + SIGNATURE_SEPARATOR.length)
  if (openPath.length === 0) {
    return EMPTY_OPEN_ROW_KEYS
  }
  const path = listedPathSpelling(
    openPath,
    (spelling) =>
      !availableRowKeys ||
      ROW_AREAS.some((area) => availableRowKeys.has(`${area}${SIGNATURE_SEPARATOR}${spelling}`)),
    foldsUnicodeSpellings
  )

  if (diffSource === 'staged' || diffSource === 'submodule-index' || diffSource === 'branch') {
    return filterAvailableRowKeys([`${diffSource}::${path}`], availableRowKeys)
  }

  // Commit scope rows reuse the branch section and its row keys.
  if (diffSource === 'commit') {
    return filterAvailableRowKeys([`branch::${path}`], availableRowKeys)
  }

  const workingTreeKeys = [`unstaged::${path}`, `untracked::${path}`]
  if (diffSource === 'unstaged') {
    return filterAvailableRowKeys(workingTreeKeys, availableRowKeys)
  }

  if (diffSource === 'edit') {
    const availableWorkingTreeKeys = filterAvailableRowKeys(workingTreeKeys, availableRowKeys)
    if (availableWorkingTreeKeys.size > 0 || !availableRowKeys) {
      return availableWorkingTreeKeys
    }
    return filterAvailableRowKeys([`staged::${path}`, `submodule-index::${path}`], availableRowKeys)
  }

  return EMPTY_OPEN_ROW_KEYS
}

function filterAvailableRowKeys(
  candidates: string[],
  availableRowKeys: Pick<ReadonlySet<string>, 'has'> | undefined
): ReadonlySet<string> {
  if (!availableRowKeys) {
    return new Set(candidates)
  }
  const keys = candidates.filter((key) => availableRowKeys.has(key))
  return keys.length > 0 ? new Set(keys) : EMPTY_OPEN_ROW_KEYS
}
