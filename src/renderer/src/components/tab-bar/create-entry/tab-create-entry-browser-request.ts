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

// The file list can omit an exact match when capped or filtered. Check only on submission.
export async function unlistedLocalDomainFile(
  query: string,
  getContext: () => {
    worktreePath: string
    runtimeContext: RuntimeFileOperationArgs
    assertCurrent: () => void
  }
): Promise<ExistingFileMatch | null> {
  let relativePath: string
  try {
    relativePath = validateNewTabEntryRelativePath(query)
  } catch {
    return null
  }
  let context: ReturnType<typeof getContext>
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
  return result.exists ? { kind: 'existing-file', matchKind: 'exact-path', relativePath } : null
}
