import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { resolveAnnotationPathInsideWorktree } from './check-annotation-path'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function openAnnotationLocation(params: {
  worktreeId: string
  path: string
  line: number
  executionHostId?: ExecutionHostId
}): void {
  const { worktreeId, path, line, executionHostId } = params
  const store = useAppStore.getState()
  const worktree = store.getKnownWorktreeById(worktreeId, executionHostId)
  if (!worktree) {
    return
  }
  const resolvedPath = resolveAnnotationPathInsideWorktree(worktree.path, path)
  if (!resolvedPath) {
    return
  }
  const { absolutePath, relativePath } = resolvedPath
  const language = detectLanguage(relativePath)

  // Use shared activation so annotation jumps join sidebar, palette and terminal-link navigation history.
  activateAndRevealWorktree(worktreeId, { providesInitialSurface: true, executionHostId })

  store.navigateTo(
    worktreeId,
    absolutePath,
    { lineNumber: line, column: 1 },
    {
      file: { relativePath, language },
      openOptions: { forceContentReload: true },
      beforeOpen: (fileId) => {
        if (language === 'markdown') {
          store.setMarkdownViewMode(fileId, 'source')
        }
      }
    }
  )
}
