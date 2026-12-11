import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  getFileExplorerOperationRoute,
  useFileListOperationOwner
} from '@/components/right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { buildWorkspaceFileContextForFile } from '@/runtime/files/workspace-file-host-routing'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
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
  const runtimeEnvironmentId =
    operationOwner.kind === 'runtime' ? operationOwner.environmentId : null
  const trimmed = query.trim()
  const requestKey =
    enabled && worktreeId && worktreePath && trimmed.length >= 2 && operationRoute
      ? `${worktreeId}\0${runtimeEnvironmentId ?? 'local'}\0${operationRoute.connectionId ?? ''}\0${worktreePath}\0${trimmed}`
      : ''

  const [settled, setSettled] = useState<{
    key: string
    symbols: WorkspaceSymbolHit[]
    error: string | null
  }>({ key: '', symbols: [], error: null })

  useEffect(() => {
    if (!requestKey || !worktreeId || !worktreePath || !operationRoute) {
      return
    }

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const searchContext = {
        worktreeId,
        worktreePath,
        connectionId: operationRoute.connectionId,
        target: operationRoute.target
      }
      void searchWorkspaceSymbols(
        { worktreePath, query: trimmed, signal: controller.signal },
        {
          searchFiles: (options, signal) => searchRuntimeFiles(searchContext, options, signal),
          readFile: async (targetPath) => {
            const perFileContext = buildWorkspaceFileContextForFile(
              worktreeId,
              worktreePath,
              targetPath,
              runtimeEnvironmentId
            )
            const result = await readWorktreeFileContent(perFileContext, targetPath)
            return { content: result.content, isBinary: result.isBinary }
          }
        }
      )
        .then((hits) => {
          if (!controller.signal.aborted) {
            setSettled({ key: requestKey, symbols: hits, error: null })
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            const rawMsg = err instanceof Error ? err.message : String(err)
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
  }, [requestKey, worktreeId, worktreePath, operationRoute, runtimeEnvironmentId, trimmed])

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
          runtimeEnvironmentId: activeFile.runtimeEnvironmentId ?? runtimeEnvironmentId,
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
  const fileId = state.openFile(
    {
      filePath: hit.filePath,
      relativePath: hit.relativePath,
      worktreeId,
      runtimeEnvironmentId,
      language,
      mode: 'edit'
    },
    { focusEditor: true, suppressActiveRuntimeFallback: runtimeEnvironmentId === null }
  )
  if (language === 'markdown') {
    state.setMarkdownViewMode(fileId, 'source')
  }
  state.setPendingEditorReveal({
    fileId,
    filePath: hit.filePath,
    line: hit.line,
    column: hit.column,
    matchLength: Math.max(0, hit.endColumn - hit.column),
    lfPosition: true
  })
}
