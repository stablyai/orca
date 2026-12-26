import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { resolveAnnotationPathInsideWorktree } from './check-annotation-path'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function openAnnotationLocation(params: {
  worktreeId: string
  path: string
  line?: number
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

  const fileId = store.openFile(
    { filePath: absolutePath, relativePath, worktreeId, language, mode: 'edit' },
    { forceContentReload: true, requireSelectionForResult: true }
  )
  const reveal = (id: string) => {
    if (line === undefined) {
      return
    }
    if (lineRevealNeedsSourceView(absolutePath, language)) {
      store.setMarkdownViewMode(id, 'source')
    }
    scheduleEditorLineReveal(useAppStore.getState, absolutePath, line, 1, id)
  }
  if (typeof fileId === 'string') {
    reveal(fileId)
  } else {
    void fileId.then((id) => {
      if (id) {
        reveal(id)
      }
    })
  }
}
