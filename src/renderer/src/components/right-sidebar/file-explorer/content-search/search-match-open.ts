import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type {
  SearchFileResult,
  SearchMatch
} from '../../../../../../shared/file-search/code-search-types'

const pendingReveals = new WeakMap<React.RefObject<number | null>, object>()

export function cancelRevealFrame(frameRef: React.RefObject<number | null>): void {
  pendingReveals.delete(frameRef)
  if (frameRef.current !== null) {
    cancelAnimationFrame(frameRef.current)
    frameRef.current = null
  }
}

export function openMatchResult(params: {
  resultOwner: FileSearchResultOwner | null
  fileResult: SearchFileResult
  match: SearchMatch
  openFile: (
    file: {
      filePath: string
      relativePath: string
      worktreeId: string
      language: string
      mode: 'edit'
      runtimeEnvironmentId: string | null
    },
    options: { suppressActiveRuntimeFallback: boolean; requireSelectionForResult: boolean }
  ) => string | Promise<string | undefined>
  setPendingEditorReveal: (
    reveal: {
      filePath: string
      fileId?: string
      line: number
      column: number
      matchLength: number
    } | null
  ) => void
  revealRafRef: React.RefObject<number | null>
  revealInnerRafRef: React.RefObject<number | null>
}): void {
  const {
    resultOwner,
    fileResult,
    match,
    openFile,
    setPendingEditorReveal,
    revealRafRef,
    revealInnerRafRef
  } = params

  if (!resultOwner) {
    return
  }

  const opened = openFile(
    {
      filePath: fileResult.filePath,
      relativePath: fileResult.relativePath,
      worktreeId: resultOwner.worktreeId,
      runtimeEnvironmentId: resultOwner.runtimeEnvironmentId,
      language: detectLanguage(fileResult.relativePath),
      mode: 'edit'
    },
    {
      suppressActiveRuntimeFallback: resultOwner.runtimeEnvironmentId === null,
      requireSelectionForResult: true
    }
  )

  cancelRevealFrame(revealRafRef)
  cancelRevealFrame(revealInnerRafRef)
  setPendingEditorReveal(null)

  const reveal = (fileId: string) => {
    // Wait two frames for tab and Monaco focus and layout, matching terminal-link navigation.
    revealRafRef.current = requestAnimationFrame(() => {
      revealInnerRafRef.current = requestAnimationFrame(() => {
        setPendingEditorReveal({
          filePath: fileResult.filePath,
          fileId,
          line: match.line,
          column: match.column,
          matchLength: match.matchLength
        })
        cancelRevealFrame(revealRafRef)
        cancelRevealFrame(revealInnerRafRef)
      })
    })
  }
  if (typeof opened === 'string') {
    reveal(opened)
  } else {
    const request = {}
    pendingReveals.set(revealRafRef, request)
    void opened.then((fileId) => {
      if (pendingReveals.get(revealRafRef) === request) {
        pendingReveals.delete(revealRafRef)
        if (fileId) {
          reveal(fileId)
        }
      }
    })
  }
}
