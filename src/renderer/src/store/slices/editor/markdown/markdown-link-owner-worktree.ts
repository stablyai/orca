import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import { isLocalExecutionHost } from '../../../../../../shared/execution-host/execution-host'
import { findMarkdownPreviewTargetWorktree } from '@/components/editor/markdown-preview/links/markdown-preview-source-routing'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import type { EditorGet } from '../types/editor-set-get'

/**
 * The local worktree that owns a link target outside the source worktree, as the preview routes it.
 * Returns null, leaving the source-worktree open, for runtime owners and workspaces another window holds.
 */
export function findLocalLinkOwnerWorktree(
  state: ReturnType<EditorGet>,
  absolutePath: string,
  sourceWorktreeId: string
): { worktreeId: string; relativePath: string } | null {
  const owner = findMarkdownPreviewTargetWorktree(
    selectWorktreesByRepo(state),
    absolutePath,
    null,
    { kind: 'local' }
  )
  if (!owner || owner.id === sourceWorktreeId) {
    return null
  }
  const relativePath = relativePathInsideRoot(owner.path, absolutePath)
  const hostId = getResolvedExecutionHostIdForWorktree(state, owner.id)
  if (
    relativePath === null ||
    !isLocalExecutionHost(hostId) ||
    !isWorkspaceOwnedByThisWindow(owner.id, hostId)
  ) {
    return null
  }
  return { worktreeId: owner.id, relativePath }
}
