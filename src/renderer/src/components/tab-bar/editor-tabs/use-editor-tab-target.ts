import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { usePerforceEditedTab } from '../../right-sidebar/perforce/use-perforce-edited-tab'

/**
 * A file tab's worktree and repo, plus its label: the display name with an "E " prefix while
 * Perforce has the file opened for edit, and the repo name when the tab sits in another workspace.
 */
// Why one hook: EditorFileTab sits at the .tsx max-lines limit, so the Perforce label rides on
// the worktree/repo lookups the tab already needs.
export function useEditorTabTarget(file: OpenFile & { tabId?: string }, t: Translate = translate) {
  const placedElsewhere = useAppStoreKey('unifiedTabsByWorktree', (unifiedTabsByWorktree) =>
    file.tabId ? editorTabWorkspace(unifiedTabsByWorktree, file.tabId) !== file.worktreeId : false
  )
  const fileHostId = getOpenFileExecutionHostId(file)
  const worktree = useWorktreeById(file.worktreeId, fileHostId)
  const repo = useAppStoreKey('repos', (repos) =>
    worktree ? resolveReviewRepository(repos, worktree) : null
  )
  // Why the file's host as fallback: a local row has no hostId, which would let a remote twin route it.
  const hostId = worktree?.hostId ?? fileHostId
  const isOpenedForEdit = usePerforceEditedTab(file, worktree?.path ?? null, repo, hostId)
  const repoSuffix = placedElsewhere && repo ? ` · ${repo.displayName}` : ''
  const tabLabel = `${isOpenedForEdit ? 'E ' : ''}${getEditorDisplayLabel(file, undefined, t)}${repoSuffix}`
  return { worktree, repo, tabLabel }
}
