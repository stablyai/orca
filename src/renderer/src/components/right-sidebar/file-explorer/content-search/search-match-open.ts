import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type { SearchFileResult, SearchMatch } from '#shared/file-search/code-search-types'
import { resolveExplorerPlacementWorkspaceId } from '../panel/file-explorer-workspace-context'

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
    options: {
      suppressActiveRuntimeFallback: boolean
      requireSelectionForResult: boolean
      placementWorkspaceId?: string
      executionHostId?: ExecutionHostId
    }
  ) => string | Promise<string | undefined>
  placementWorkspaceId?: string | null
  hostId?: ExecutionHostId
  setMarkdownViewMode: (fileId: string, mode: 'source') => void
  setPendingEditorReveal: (reveal: PendingEditorReveal | null) => void
  revealRafRef: React.RefObject<number | null>
  revealInnerRafRef: React.RefObject<number | null>
}): void {
  const {
    resultOwner,
    fileResult,
    match,
    openFile,
    placementWorkspaceId,
    setMarkdownViewMode,
    setPendingEditorReveal,
    revealRafRef,
    revealInnerRafRef
  } = params

  if (!resultOwner) {
    return
  }

  const language = detectLanguage(fileResult.relativePath)
  const placementId = resolveExplorerPlacementWorkspaceId(
    resultOwner.worktreeId,
    placementWorkspaceId
  )
  const executionHostId = params.hostId ?? parseExecutionHostId(resultOwner.executionHostId)?.id
  const opened = openFile(
    {
      filePath: fileResult.filePath,
      relativePath: fileResult.relativePath,
      worktreeId: resultOwner.worktreeId,
      runtimeEnvironmentId: resultOwner.runtimeEnvironmentId,
      language,
      mode: 'edit'
    },
    {
      suppressActiveRuntimeFallback: resultOwner.runtimeEnvironmentId === null,
      requireSelectionForResult: true,
      ...(placementId ? { placementWorkspaceId: placementId } : {}),
      ...(executionHostId ? { executionHostId } : {})
    }
  )
  cancelRevealFrame(revealRafRef)
  cancelRevealFrame(revealInnerRafRef)
  setPendingEditorReveal(null)

  const reveal = (fileId: string) => {
    if (lineRevealNeedsSourceView(fileResult.filePath, language)) {
      setMarkdownViewMode(fileId, 'source')
    }
    // Wait two frames for tab and Monaco focus and layout, matching terminal-link navigation.
    revealRafRef.current = requestAnimationFrame(() => {
      revealInnerRafRef.current = requestAnimationFrame(() => {
        setPendingEditorReveal({
          filePath: fileResult.filePath,
          fileId,
          line: match.line,
          column: match.column,
          matchLength: match.matchLength,
          lfPosition: true,
          diskMatch: { match, fileMatches: fileResult.matches }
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
