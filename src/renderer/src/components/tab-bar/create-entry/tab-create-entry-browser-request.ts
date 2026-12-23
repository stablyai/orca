import {
  buildSearchUrl,
  type SearchUrlOptions
} from '../../../../../shared/browser/navigation/browser-url'
import type { OpenWorkspaceBrowserTabRequest } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { joinPath } from '@/lib/path'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { validateNewTabEntryRelativePath } from './tab-create-entry-path-validation'
import { TabEntrySelectionRequired } from './tab-create-entry-copy'
import type { ExistingFileMatch } from './tab-create-entry-file-matches'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import type { TabEntryActionClassification } from './tab-create-entry-classifier'

type NetworkTabEntryClassification = Extract<
  TabEntryActionClassification,
  { kind: 'explicit-url' | 'host-url' | 'search' }
>

export function isNetworkTabEntry(
  classification: TabEntryActionClassification
): classification is NetworkTabEntryClassification {
  return (
    classification.kind === 'explicit-url' ||
    classification.kind === 'host-url' ||
    classification.kind === 'search'
  )
}

export function getNetworkTabRequest(
  classification: NetworkTabEntryClassification,
  { worktreeId, groupId }: { worktreeId: string; groupId: string },
  searchUrlOptions?: SearchUrlOptions
): OpenWorkspaceBrowserTabRequest {
  const target = { workspaceId: worktreeId, targetGroupId: groupId }
  if (classification.kind === 'search') {
    return {
      ...target,
      url: buildSearchUrl(classification.query, classification.engine, searchUrlOptions),
      intent: { kind: 'search', engine: classification.engine }
    }
  }
  return { ...target, url: classification.url, intent: { kind: 'url' } }
}

export type TabEntryFileContext = {
  worktreePath: string
  runtimeContext: RuntimeFileOperationArgs
  assertCurrent: () => void
}

// The file list can omit an exact match when capped or filtered. Check only on submission.
export async function unlistedLocalDomainFile(
  query: string,
  fileList: RuntimeFileListState,
  getContext: () => TabEntryFileContext
): Promise<ExistingFileMatch | null> {
  // Never forward URL parameters or fragments to the workspace file host.
  if (/[?#]/.test(query)) {
    throw new TabEntrySelectionRequired()
  }
  if (query.trimEnd().endsWith('/')) {
    return null
  }
  let relativePath: string
  try {
    relativePath = validateNewTabEntryRelativePath(query)
  } catch {
    throw new TabEntrySelectionRequired()
  }
  let context: TabEntryFileContext
  try {
    context = getContext()
  } catch {
    throw new TabEntrySelectionRequired()
  }
  const [result] = await withTimeout(
    runtimePathsExist(
      context.runtimeContext,
      [joinPath(context.worktreePath, relativePath)],
      undefined,
      { codedAbsenceOnly: true }
    ),
    1500,
    []
  )
  context.assertCurrent()
  if (!result || 'error' in result) {
    throw new TabEntrySelectionRequired()
  }
  if (result.exists) {
    return { kind: 'existing-file', matchKind: 'exact-path', relativePath }
  }
  // A literal miss cannot rule out a case- or Unicode-normalized match in an incomplete index.
  if (fileList.loadError || fileList.loading || fileList.truncated || fileList.querySkipped) {
    throw new TabEntrySelectionRequired()
  }
  return null
}
