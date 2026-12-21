import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { createUntitledFileInActiveWorkspace } from '../opening/untitled-file-creation'
import type { EditorGet } from '../types/editor-set-get'

export async function openNewMarkdownInWorkspace(
  get: EditorGet,
  groupId: string | undefined
): Promise<void> {
  const created = await createUntitledFileInActiveWorkspace(
    get,
    groupId,
    async (context) => {
      const { createUntitledMarkdownFileWithTemplateSelection } = await loadChunkWithRetry(
        () => import('@/lib/editor/file-operations/create-untitled-markdown'),
        { reloadKey: 'markdown-preview-actions', canRecover: () => false }
      )
      return createUntitledMarkdownFileWithTemplateSelection(
        context.worktreePath,
        context.worktreeId,
        context.connectionId,
        context.target,
        context.operationProvenance,
        context.expectedSshConnectionGeneration,
        context.expectedSshTargetId,
        context.expectedExecutionHostId,
        context.assertOperationCurrent
      )
    },
    'Failed to create untitled markdown file.'
  )
  if (created) {
    get().recordFeatureInteraction('markdown-file-created')
  }
}
