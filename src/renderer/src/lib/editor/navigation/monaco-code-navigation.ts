import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { findIndexedFolderWorkspaceOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { buildWorkspaceFileContext } from '@/runtime/files/workspace-file-host-routing'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import {
  resolveGrammarForFile,
  SUPPORTED_NAVIGATION_MONACO_LANGUAGES
} from './language-grammar-registry'
import { resolveSymbolDefinitions, type DefinitionSearchHost } from './symbol-definition-resolver'
import {
  disposeNavigationPreviewModels,
  ensureNavigationPreviewModel,
  getNavigationModelInstanceId
} from './monaco-navigation-preview-models'

export type NavigationModelContext = {
  worktreeId: string
  filePath: string
  relativePath: string
}

type RegisteredModelEntry = {
  context: NavigationModelContext
  refCount: number
}

type PendingCrossFileTarget = {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null
  line: number
  column: number
  matchLength: number
}

const modelContexts = new Map<string, RegisteredModelEntry>()
const pendingCrossFileTargets = new Map<string, PendingCrossFileTarget>()
const MAX_PENDING_TARGETS = 128

export function registerNavigationModelContext(
  modelUri: string,
  context: NavigationModelContext
): () => void {
  const existing = modelContexts.get(modelUri)
  if (existing) {
    existing.context = context
    existing.refCount += 1
  } else {
    modelContexts.set(modelUri, { context, refCount: 1 })
  }

  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    const entry = modelContexts.get(modelUri)
    if (!entry) {
      return
    }
    entry.refCount -= 1
    if (entry.refCount <= 0) {
      modelContexts.delete(modelUri)
    }
  }
}

function rememberCrossFileTarget(uriKey: string, target: PendingCrossFileTarget): void {
  if (pendingCrossFileTargets.size >= MAX_PENDING_TARGETS) {
    const oldest = pendingCrossFileTargets.keys().next().value
    if (oldest !== undefined) {
      pendingCrossFileTargets.delete(oldest)
    }
  }
  pendingCrossFileTargets.set(uriKey, target)
}

function resolveWorktreeRoot(
  worktreeId: string,
  filePath: string,
  relativePath: string
): string | null {
  const state = useAppStore.getState()
  const worktree = findWorktreeById(state, worktreeId)
  if (worktree?.path) {
    return worktree.path
  }
  const folderWorkspace = findIndexedFolderWorkspaceOwner(selectFolderWorkspaces(state), worktreeId)
  if (folderWorkspace?.folderPath) {
    return folderWorkspace.folderPath
  }
  // Fallback: derive root when filePath ends with relativePath.
  const normFile = filePath.replace(/\\/g, '/')
  const normRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normRel && normFile.endsWith(`/${normRel}`)) {
    return filePath.slice(0, filePath.length - normRel.length - 1)
  }
  return null
}

function openCrossFileDefinition(
  target: PendingCrossFileTarget,
  selectionOrPosition?: Monaco.IRange | Monaco.IPosition
): boolean {
  const state = useAppStore.getState()
  const language = detectLanguage(target.relativePath)
  const fileId = state.openFile(
    {
      filePath: target.filePath,
      relativePath: target.relativePath,
      worktreeId: target.worktreeId,
      runtimeEnvironmentId: target.runtimeEnvironmentId,
      language,
      mode: 'edit'
    },
    {
      focusEditor: true,
      suppressActiveRuntimeFallback: target.runtimeEnvironmentId === null
    }
  )
  if (language === 'markdown') {
    state.setMarkdownViewMode(fileId, 'source')
  }

  const line =
    selectionOrPosition && 'startLineNumber' in selectionOrPosition
      ? selectionOrPosition.startLineNumber
      : (selectionOrPosition?.lineNumber ?? target.line)
  const column =
    selectionOrPosition && 'startColumn' in selectionOrPosition
      ? selectionOrPosition.startColumn
      : (selectionOrPosition?.column ?? target.column)
  const matchLength =
    selectionOrPosition &&
    'startLineNumber' in selectionOrPosition &&
    selectionOrPosition.startLineNumber === selectionOrPosition.endLineNumber
      ? Math.max(0, selectionOrPosition.endColumn - selectionOrPosition.startColumn)
      : target.matchLength

  state.setPendingEditorReveal({
    fileId,
    filePath: target.filePath,
    line,
    column,
    matchLength,
    lfPosition: true
  })
  return true
}

export function installMonacoCodeNavigation(monaco: typeof Monaco): () => void {
  const openerDisposable = monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      const target = pendingCrossFileTargets.get(resource.toString())
      if (!target) {
        return false
      }
      return openCrossFileDefinition(target, selectionOrPosition)
    }
  })

  const providerDisposable = monaco.languages.registerDefinitionProvider(
    [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES],
    {
      async provideDefinition(model, position, token) {
        const entry = modelContexts.get(model.uri.toString())
        if (!entry || !entry.context.worktreeId) {
          return null
        }

        const { worktreeId, filePath, relativePath } = entry.context
        const worktreePath = resolveWorktreeRoot(worktreeId, filePath, relativePath)
        if (!worktreePath) {
          return null
        }

        const state = useAppStore.getState()
        const runtimeEnvironmentId =
          runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId) ?? null
        const fileContext = buildWorkspaceFileContext(
          worktreeId,
          worktreePath,
          runtimeEnvironmentId
        )

        const controller = new AbortController()
        const cancelSub = token.onCancellationRequested(() => controller.abort())
        try {
          const lineText = model.getLineContent(position.lineNumber)
          const word = model.getWordAtPosition(position)
          const symbolName = word?.word ?? ''
          const languageId = model.getLanguageId()

          const readCache = new Map<string, string>()
          const host: DefinitionSearchHost = {
            searchFiles: (options, signal) => searchRuntimeFiles(fileContext, options, signal),
            readFile: async (targetPath) => {
              const result = await readWorktreeFileContent(fileContext, targetPath)
              if (!result.isBinary) {
                readCache.set(targetPath, result.content)
              }
              return { content: result.content, isBinary: result.isBinary }
            },
            pathsExist: async (paths) => {
              const rows = await runtimePathsExist(fileContext, paths)
              return rows.map((row) => 'exists' in row && row.exists === true)
            }
          }

          const targets = await resolveSymbolDefinitions(
            {
              worktreePath,
              filePath,
              relativePath,
              languageId,
              sourceText: model.getValue(),
              lineText,
              lineNumber: position.lineNumber,
              column: position.column,
              symbolName,
              modelInstanceId: getNavigationModelInstanceId(model),
              contentVersion: model.getVersionId(),
              signal: controller.signal
            },
            host
          )

          if (token.isCancellationRequested || targets.length === 0) {
            return null
          }

          const grammar = resolveGrammarForFile(relativePath || filePath, languageId)
          const importAtCursor = grammar
            ? extractImportSpecifierAtColumn(lineText, position.column, grammar.family)
            : null
          const originSelectionRange: Monaco.IRange | undefined = importAtCursor
            ? {
                startLineNumber: position.lineNumber,
                startColumn: importAtCursor.startColumn,
                endLineNumber: position.lineNumber,
                endColumn: importAtCursor.endColumn
              }
            : word
              ? {
                  startLineNumber: position.lineNumber,
                  startColumn: word.startColumn,
                  endLineNumber: position.lineNumber,
                  endColumn: word.endColumn
                }
              : undefined

          const normalizedSourceRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
          return targets.map((target): Monaco.languages.LocationLink => {
            const isSameFile =
              target.filePath === filePath ||
              target.relativePath.replace(/\\/g, '/').replace(/^\/+/, '') === normalizedSourceRel
            const targetUri = isSameFile ? model.uri : monaco.Uri.file(target.filePath)
            if (!isSameFile) {
              rememberCrossFileTarget(targetUri.toString(), {
                filePath: target.filePath,
                relativePath: target.relativePath,
                worktreeId,
                runtimeEnvironmentId,
                line: target.line,
                column: target.column,
                matchLength:
                  target.line === target.endLine ? Math.max(0, target.endColumn - target.column) : 0
              })
              if (targets.length > 1) {
                const cachedContent = readCache.get(target.filePath)
                if (cachedContent !== undefined) {
                  ensureNavigationPreviewModel(
                    monaco,
                    targetUri,
                    cachedContent,
                    target.relativePath
                  )
                }
              }
            }
            const range: Monaco.IRange = {
              startLineNumber: target.line,
              startColumn: target.column,
              endLineNumber: target.endLine,
              endColumn: target.endColumn
            }
            return {
              originSelectionRange,
              uri: targetUri,
              range,
              targetSelectionRange: range
            }
          })
        } finally {
          cancelSub.dispose()
        }
      }
    }
  )

  return () => {
    openerDisposable.dispose()
    providerDisposable.dispose()
    disposeNavigationPreviewModels()
  }
}
