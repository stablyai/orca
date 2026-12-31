import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import { areSameFilePaths } from './definition-candidate-ranking'
import { findReachablePrivateMembers } from './document-symbol-nesting'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import { installPluginNavigationGrammars } from './plugin-navigation-grammars'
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
  type PendingCrossFileTarget
} from './monaco-navigation-context'
import {
  buildEditorOriginLocation,
  clearPendingNavigationRestore,
  extractTargetCoords,
  openSameFileNavigationJump,
  recordNavigationHistoryJump
} from './monaco-navigation-history-controller'
import {
  disposeNavigationPreviewModels,
  getNavigationModelInstanceId,
  hydrateCrossFilePreviewModels
} from './monaco-navigation-preview-models'
import { registerAstEditorFeatures } from './monaco-ast-editor-features'
import {
  readCachedSymbols,
  registerExtraNavigationProviders,
  STANDALONE_FILE_HOST
} from './monaco-navigation-providers'
import { privateNameAtCursor } from './same-file-definition-scan'
import { resolveSymbolDefinitions } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export { getNavigationModelContext, registerNavigationModelContext }

function cachedDefinitionPreview(
  model: Monaco.editor.ITextModel,
  position: Monaco.IPosition
): Monaco.languages.Location[] {
  const symbols = readCachedSymbols(model)
  const word = symbols && model.getWordAtPosition(position)
  if (!symbols || !word) {
    return []
  }
  const privateName = privateNameAtCursor({
    lineText: model.getLineContent(position.lineNumber),
    column: position.column,
    symbolName: word.word
  })
  const privateMembers = privateName
    ? findReachablePrivateMembers(symbols, privateName, position)
    : []
  const targets =
    privateMembers.length > 0
      ? privateMembers
      : symbols.filter((symbol) => symbol.name === word.word)
  return targets
    .filter((symbol) => !symbol.outlineOnly)
    .map((symbol) => ({ uri: model.uri, range: symbol.selectionRange }))
}

function openCrossFileDefinition(
  source: Monaco.editor.ICodeEditor,
  target: PendingCrossFileTarget,
  selectionOrPosition?: Monaco.IRange | Monaco.IPosition
): boolean {
  const state = useAppStore.getState()
  const originLocation = buildEditorOriginLocation(source)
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

  // References and Peek can open another line of the file than the one remembered.
  const lineContent = line === target.line ? target.lineContent : undefined
  const language = detectLanguage(target.relativePath)
  const opened = state.openFile(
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
      suppressActiveRuntimeFallback: target.runtimeEnvironmentId === null,
      requireSelectionForResult: true
    }
  )
  const finishReveal = (fileId: string | undefined): void => {
    if (!fileId) {
      return
    }
    if (lineRevealNeedsSourceView(target.filePath, language)) {
      state.setMarkdownViewMode(fileId, 'source')
    }

    state.setPendingEditorReveal({
      fileId,
      filePath: target.filePath,
      line,
      column,
      matchLength,
      lfPosition: true,
      diskMatch:
        lineContent === undefined
          ? undefined
          : { match: { line, column, matchLength, lineContent } }
    })
  }
  if (typeof opened === 'string') {
    finishReveal(opened)
  } else {
    void opened.then(finishReveal)
  }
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
        return openSameFileNavigationJump(source, selectionOrPosition)
      }
      return false
    }
  })

  const definitionDisposable = monaco.languages.registerDefinitionProvider(
    [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES],
    {
      async provideDefinition(model, position, token, context?: { isPreview: boolean }) {
        if (token.isCancellationRequested || model.getValueLength() > MAX_PARSE_BYTES) {
          return null
        }
        // Our Monaco patch distinguishes passive modifier gestures from click, F12 and Peek.
        if (context?.isPreview) {
          return cachedDefinitionPreview(model, position)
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
                    ctx.worktreePath,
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
                  target.line === target.endLine
                    ? Math.max(0, target.endColumn - target.column)
                    : 0,
                lineContent: target.lineContent
              })
              // Peek resolves locations through Monaco's model registry.
              if (!monaco.editor.getModel(targetUri)) {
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

  const disposePluginGrammars = installPluginNavigationGrammars()
  const extraDisposables = [
    ...registerExtraNavigationProviders(monaco, {
      resolveModelNavContext,
      rememberCrossFileTarget
    }),
    ...registerAstEditorFeatures(monaco)
  ]

  return () => {
    openerDisposable.dispose()
    definitionDisposable.dispose()
    for (const disposable of extraDisposables) {
      disposable.dispose()
    }
    disposePluginGrammars()
    clearPendingNavigationRestore()
    disposeNavigationPreviewModels()
  }
}
