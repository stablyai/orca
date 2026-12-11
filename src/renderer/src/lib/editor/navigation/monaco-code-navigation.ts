import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { areSameFilePaths } from './definition-candidate-ranking'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import {
  resolveGrammarForFile,
  SUPPORTED_NAVIGATION_MONACO_LANGUAGES
} from './language-grammar-registry'
import {
  buildNavigationTargetUri,
  getNavigationModelContext,
  getPendingCrossFileTarget,
  registerNavigationModelContext,
  rememberCrossFileTarget,
  resolveModelNavContext,
  type NavigationModelContext,
  type PendingCrossFileTarget
} from './monaco-navigation-context'
import {
  clearPendingNavigationRestore,
  recordNavigationHistoryJump
} from './monaco-navigation-history-controller'
import {
  disposeNavigationPreviewModels,
  getNavigationModelInstanceId,
  hydrateCrossFilePreviewModels
} from './monaco-navigation-preview-models'
import {
  registerExtraNavigationProviders,
  STANDALONE_FILE_HOST
} from './monaco-navigation-providers'
import { editorNavigationHistory } from './navigation-history'
import { resolveSymbolDefinitions } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export { getNavigationModelContext, registerNavigationModelContext, type NavigationModelContext }

function extractTargetCoords(
  selectionOrPosition: Monaco.IRange | Monaco.IPosition | undefined,
  fallback: { line: number; column: number; matchLength: number }
): { line: number; column: number; matchLength: number } {
  const line =
    selectionOrPosition && 'startLineNumber' in selectionOrPosition
      ? selectionOrPosition.startLineNumber
      : (selectionOrPosition?.lineNumber ?? fallback.line)
  const column =
    selectionOrPosition && 'startColumn' in selectionOrPosition
      ? selectionOrPosition.startColumn
      : (selectionOrPosition?.column ?? fallback.column)
  const selectedSpan =
    selectionOrPosition &&
    'startLineNumber' in selectionOrPosition &&
    selectionOrPosition.startLineNumber === selectionOrPosition.endLineNumber
      ? selectionOrPosition.endColumn - selectionOrPosition.startColumn
      : 0
  return { line, column, matchLength: selectedSpan > 0 ? selectedSpan : fallback.matchLength }
}

function buildSourceOrigin(source: Monaco.editor.ICodeEditor) {
  const sourceModel = source.getModel()
  const sourceContext = sourceModel ? getNavigationModelContext(sourceModel.uri.toString()) : null
  const sourcePos = source.getPosition()
  if (!sourceContext || !sourcePos) {
    return null
  }
  const state = useAppStore.getState()
  return {
    worktreeId: sourceContext.worktreeId,
    filePath: sourceContext.filePath,
    relativePath: sourceContext.relativePath,
    runtimeEnvironmentId:
      runtimeEnvironmentIdOrLocalUnlessTwin(state, sourceContext.worktreeId) ?? null,
    line: sourcePos.lineNumber,
    column: sourcePos.column,
    mode: sourceContext.mode ?? 'edit',
    diffSide: sourceContext.diffSide
  }
}

function openSameFileJump(
  source: Monaco.editor.ICodeEditor,
  selectionOrPosition?: Monaco.IRange | Monaco.IPosition
): boolean {
  const origin = buildSourceOrigin(source)
  if (!origin || !selectionOrPosition) {
    return false
  }
  const { line, column } = extractTargetCoords(selectionOrPosition, {
    line: origin.line,
    column: origin.column,
    matchLength: 0
  })
  recordNavigationHistoryJump(origin, { ...origin, line, column })
  editorNavigationHistory.runRestoring(() => {
    const pos = { lineNumber: line, column }
    source.setPosition(pos)
    source.revealPositionInCenterIfOutsideViewport(pos)
    source.focus()
  })
  return true
}

function openCrossFileDefinition(
  source: Monaco.editor.ICodeEditor,
  target: PendingCrossFileTarget,
  selectionOrPosition?: Monaco.IRange | Monaco.IPosition
): boolean {
  const state = useAppStore.getState()
  const originLocation = buildSourceOrigin(source)
  const { line, column, matchLength } = extractTargetCoords(selectionOrPosition, target)

  recordNavigationHistoryJump(originLocation, {
    worktreeId: target.worktreeId,
    filePath: target.filePath,
    relativePath: target.relativePath,
    runtimeEnvironmentId: target.runtimeEnvironmentId,
    line,
    column,
    mode: 'edit'
  })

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
    openCodeEditor(source, resource, selectionOrPosition) {
      const resourceKey = resource.toString()
      const target = getPendingCrossFileTarget(resourceKey)
      if (target) {
        return openCrossFileDefinition(source, target, selectionOrPosition)
      }
      if (source.getModel()?.uri.toString() === resourceKey) {
        return openSameFileJump(source, selectionOrPosition)
      }
      return false
    }
  })

  const definitionDisposable = monaco.languages.registerDefinitionProvider(
    [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES],
    {
      async provideDefinition(model, position, token) {
        if (model.getValueLength() > MAX_PARSE_BYTES) {
          return null
        }
        const ctx = resolveModelNavContext(model)
        const filePath = ctx?.filePath ?? model.uri.path
        const relativePath = ctx?.relativePath ?? model.uri.path

        const controller = new AbortController()
        const cancelSub = token.onCancellationRequested(() => controller.abort())
        try {
          const lineText = model.getLineContent(position.lineNumber)
          const word = model.getWordAtPosition(position)
          const symbolName = word?.word ?? ''
          const languageId = model.getLanguageId()

          const targets = await resolveSymbolDefinitions(
            {
              worktreePath: ctx?.worktreePath ?? '',
              worktreeId: ctx?.worktreeId,
              runtimeEnvironmentId: ctx?.runtimeEnvironmentId,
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
            ctx?.host ?? STANDALONE_FILE_HOST
          )

          if (token.isCancellationRequested || targets.length === 0) {
            return null
          }

          const grammar = resolveGrammarForFile(relativePath || filePath, languageId)
          const importAtCursor =
            grammar && ctx
              ? extractImportSpecifierAtColumn(lineText, position.column, grammar.family, {
                  allowNonRelative: grammar.family === 'ecmascript'
                })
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

          const crossFilePreviewTargets: {
            filePath: string
            relativePath: string
            uri: Monaco.Uri
          }[] = []
          const links = targets.map((target): Monaco.languages.LocationLink => {
            const isSameFile =
              areSameFilePaths(target.filePath, filePath, ctx?.worktreePath) ||
              areSameFilePaths(target.relativePath, relativePath, ctx?.worktreePath)
            const targetUri =
              isSameFile || !ctx
                ? model.uri
                : buildNavigationTargetUri(
                    monaco,
                    target.filePath,
                    ctx.worktreeId,
                    ctx.runtimeEnvironmentId
                  )
            if (!isSameFile && ctx) {
              rememberCrossFileTarget(targetUri.toString(), {
                filePath: target.filePath,
                relativePath: target.relativePath,
                worktreeId: ctx.worktreeId,
                runtimeEnvironmentId: ctx.runtimeEnvironmentId,
                line: target.line,
                column: target.column,
                matchLength:
                  target.line === target.endLine ? Math.max(0, target.endColumn - target.column) : 0
              })
              if (targets.length > 1) {
                crossFilePreviewTargets.push({
                  filePath: target.filePath,
                  relativePath: target.relativePath,
                  uri: targetUri
                })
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

          if (crossFilePreviewTargets.length > 0 && ctx) {
            await hydrateCrossFilePreviewModels(
              monaco,
              crossFilePreviewTargets,
              ctx.readCache,
              ctx.host.readFile,
              () => token.isCancellationRequested
            )
          }
          return token.isCancellationRequested ? null : links
        } finally {
          cancelSub.dispose()
        }
      }
    }
  )

  const extraDisposables = registerExtraNavigationProviders(monaco, {
    resolveModelNavContext,
    rememberCrossFileTarget
  })

  return () => {
    openerDisposable.dispose()
    definitionDisposable.dispose()
    for (const disposable of extraDisposables) {
      disposable.dispose()
    }
    clearPendingNavigationRestore()
    disposeNavigationPreviewModels()
  }
}
