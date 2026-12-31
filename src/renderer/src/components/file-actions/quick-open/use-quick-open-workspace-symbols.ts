import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { errorMessage } from '#shared/errors/error-message'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import {
  getFileExplorerOperationRoute,
  useFileListOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { recordNavigationHistoryJump } from '@/lib/editor/navigation/monaco-navigation-history-controller'
import {
  searchWorkspaceSymbols,
  type WorkspaceSymbolHit
} from '@/lib/editor/navigation/workspace-symbol-resolver'

const SYMBOL_SEARCH_DEBOUNCE_MS = 120

export function useQuickOpenWorkspaceSymbols({
  enabled,
  worktreeId,
  worktreePath,
  query
}: {
  enabled: boolean
  worktreeId: string | null
  worktreePath: string | null
  query: string
}): {
  symbols: WorkspaceSymbolHit[]
  loading: boolean
  error: string | null
  runtimeEnvironmentId: string | null
} {
  const operationOwner = useFileListOperationOwner(worktreeId)
  const operationRoute = getFileExplorerOperationRoute(operationOwner)
  const routeConnectionId = operationRoute?.connectionId
  const routeTargetKind = operationRoute?.target.kind ?? null
  const routeTargetEnvironmentId =
    operationRoute?.target.kind === 'environment' ? operationRoute.target.environmentId : null
  const runtimeEnvironmentId =
    operationOwner.kind === 'runtime' ? operationOwner.environmentId : null
  const trimmed = query.trim()
  const requestKey =
    enabled && worktreeId && worktreePath && trimmed.length >= 2 && routeTargetKind
      ? `${worktreeId}\0${runtimeEnvironmentId ?? 'local'}\0${routeConnectionId ?? ''}\0${routeTargetKind}:${routeTargetEnvironmentId ?? ''}\0${worktreePath}\0${trimmed}`
      : ''

  const [settled, setSettled] = useState<{
    key: string
    symbols: WorkspaceSymbolHit[]
    error: string | null
  }>({ key: '', symbols: [], error: null })

  useEffect(() => {
    if (!requestKey || !worktreeId || !worktreePath || !routeTargetKind) {
      return
    }

    const target: RuntimeFileOperationArgs['target'] =
      routeTargetKind === 'environment' && routeTargetEnvironmentId
        ? { kind: 'environment', environmentId: routeTargetEnvironmentId }
        : { kind: 'local' }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const searchContext = {
        worktreeId,
        worktreePath,
        connectionId: routeConnectionId,
        target
      }
      const showHits = (hits: WorkspaceSymbolHit[]): void => {
        if (!controller.signal.aborted) {
          setSettled({ key: requestKey, symbols: hits, error: null })
        }
      }
      void searchWorkspaceSymbols(
        { worktreePath, query: trimmed, signal: controller.signal, onFirstHits: showHits },
        {
          searchFiles: (options, signal) => searchRuntimeFiles(searchContext, options, signal),
          readFile: async (targetPath) => {
            const result = await readWorktreeFileContent(searchContext, targetPath)
            return { content: withoutByteOrderMark(result.content), isBinary: result.isBinary }
          }
        }
      )
        .then(showHits)
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            const rawMsg = errorMessage(err)
            setSettled({
              key: requestKey,
              symbols: [],
              error: unwrapIpcErrorMessage(rawMsg) || 'Symbol search unavailable.'
            })
          }
        })
    }, SYMBOL_SEARCH_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [
    requestKey,
    worktreeId,
    worktreePath,
    routeConnectionId,
    routeTargetKind,
    routeTargetEnvironmentId,
    trimmed
  ])

  const isCurrentSettled = requestKey !== '' && settled.key === requestKey
  return {
    symbols: isCurrentSettled ? settled.symbols : [],
    loading: requestKey !== '' && !isCurrentSettled,
    error: isCurrentSettled ? settled.error : null,
    runtimeEnvironmentId
  }
}

/** Opens a workspace symbol result in the editor at its exact line/column and records navigation history. */
export function openWorkspaceSymbolHit(
  hit: WorkspaceSymbolHit,
  worktreeId: string,
  runtimeEnvironmentId: string | null
): void {
  const state = useAppStore.getState()
  const activeFile =
    state.activeTabType === 'editor'
      ? state.openFiles.find((f) => f.id === state.activeFileId)
      : undefined
  const origin =
    activeFile && activeFile.worktreeId === worktreeId
      ? {
          worktreeId,
          filePath: activeFile.filePath,
          relativePath: activeFile.relativePath,
          runtimeEnvironmentId:
            activeFile.runtimeEnvironmentId !== undefined
              ? activeFile.runtimeEnvironmentId
              : runtimeEnvironmentId,
          line: state.editorCursorLine[activeFile.id] ?? 1,
          column: 1,
          mode: activeFile.mode === 'diff' ? ('diff' as const) : ('edit' as const)
        }
      : null

  recordNavigationHistoryJump(origin, {
    worktreeId,
    filePath: hit.filePath,
    relativePath: hit.relativePath,
    runtimeEnvironmentId,
    line: hit.line,
    column: hit.column,
    mode: 'edit'
  })

  const language = detectLanguage(hit.relativePath)
  const opened = state.openFile(
    {
      filePath: hit.filePath,
      relativePath: hit.relativePath,
      worktreeId,
      runtimeEnvironmentId,
      language,
      mode: 'edit'
    },
    {
      focusEditor: true,
      suppressActiveRuntimeFallback: runtimeEnvironmentId === null,
      requireSelectionForResult: true
    }
  )
  const finishReveal = (fileId: string | undefined): void => {
    if (!fileId) {
      return
    }
    if (lineRevealNeedsSourceView(hit.filePath, language)) {
      state.setMarkdownViewMode(fileId, 'source')
    }
    const { line, column, lineContent } = hit
    const matchLength = Math.max(0, hit.endColumn - hit.column)
    state.setPendingEditorReveal({
      fileId,
      filePath: hit.filePath,
      line,
      column,
      matchLength,
      lfPosition: true,
      diskMatch: { match: { line, column, matchLength, lineContent } }
    })
  }
  if (typeof opened === 'string') {
    finishReveal(opened)
  } else {
    void opened.then(finishReveal)
  }
}
