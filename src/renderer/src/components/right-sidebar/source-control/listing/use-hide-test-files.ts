import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '#shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { isHideableTestPath } from '#shared/git/status/hideable-test-path'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getActiveOpenFilePath } from './active-open-file-keys'
import { useActiveOpenFileSignature } from './use-row-opening'

export function useHideTestFilesState(
  activeWorktreeId: string | null,
  branchSummary: GitBranchCompareSummary | null,
  scopeCommitOid: string | null
) {
  const hideTestFiles = useAppStoreKey(
    'settings',
    (settings) => settings?.sourceControlHideTestFiles === true
  )
  const activeOpenFileSignature = useActiveOpenFileSignature(
    activeWorktreeId,
    branchSummary,
    scopeCommitOid
  )
  const keepVisiblePath = hideTestFiles ? getActiveOpenFilePath(activeOpenFileSignature) : null
  return { hide: { hideTestFiles, keepVisiblePath }, activeOpenFileSignature }
}

// Only what the current scope lists: commit view shows no uncommitted entries, uncommitted scope no branch ones.
export function hasHideableTests(
  changeScopeKind: string,
  entries: GitStatusEntry[],
  scopedBranchEntries: GitBranchChangeEntry[]
): boolean {
  return (
    (changeScopeKind !== 'commit' && entries.some((entry) => isHideableTestPath(entry.path))) ||
    scopedBranchEntries.some((entry) => isHideableTestPath(entry.path))
  )
}
