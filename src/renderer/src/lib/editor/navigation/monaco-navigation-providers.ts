import type * as Monaco from 'monaco-editor'
import { areSameFilePaths, createTimedLruCache } from './definition-candidate-ranking'
import {
  resolveGrammarForFile,
  SUPPORTED_NAVIGATION_MONACO_LANGUAGES
} from './language-grammar-registry'
import { buildNavigationTargetUri } from './monaco-navigation-context'
import {
  getNavigationModelInstanceId,
  hydrateCrossFilePreviewModels
} from './monaco-navigation-preview-models'
import type { DefinitionSearchHost } from './symbol-definition-resolver'
import { registerNavigationHover } from './monaco-navigation-hover'
import { resolveSymbolReferences } from './symbol-references-resolver'
import {
  flattenDocumentSymbols,
  nestDocumentSymbols,
  type CachedDocumentSymbol
} from './document-symbol-nesting'
import { findAllDefinitionsInText, isIdentifierAtPosition } from './navigation-worker-client'
import type { DocumentSymbolKindName } from './tree-sitter-document-queries'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export type ResolvedEditorNavContext = {
  worktreeId: string
  worktreePath: string
  filePath: string
  relativePath: string
  runtimeEnvironmentId: string | null
  host: DefinitionSearchHost
  readCache: Map<string, string>
}

export type RegisterExtraProvidersDeps = {
  resolveModelNavContext: (model: Monaco.editor.ITextModel) => ResolvedEditorNavContext | null
  rememberCrossFileTarget: (
    uriKey: string,
    target: {
      filePath: string
      relativePath: string
      worktreeId: string
      runtimeEnvironmentId: string | null
      line: number
      column: number
      matchLength: number
    },
    options?: { keepExisting?: boolean }
  ) => void
}

const docSymbolCache = createTimedLruCache<CachedDocumentSymbol[]>(16, 60_000)

function documentSymbolKey(model: Monaco.editor.ITextModel): string {
  return `${getNavigationModelInstanceId(model)}:${model.getVersionId()}:${model.getLanguageId()}`
}

export function readCachedSymbols(model: Monaco.editor.ITextModel) {
  const symbols = docSymbolCache.get(documentSymbolKey(model))
  return symbols && flattenDocumentSymbols(symbols)
}

export const STANDALONE_FILE_HOST: DefinitionSearchHost = {
  searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
  readFile: async () => null,
  pathsExist: async (paths) => paths.map(() => false)
}

function toMonacoSymbolKind(
  monaco: typeof Monaco,
  kind: DocumentSymbolKindName
): Monaco.languages.SymbolKind {
  const map: Record<DocumentSymbolKindName, Monaco.languages.SymbolKind> = {
    function: monaco.languages.SymbolKind.Function,
    method: monaco.languages.SymbolKind.Method,
    class: monaco.languages.SymbolKind.Class,
    interface: monaco.languages.SymbolKind.Interface,
    enum: monaco.languages.SymbolKind.Enum,
    struct: monaco.languages.SymbolKind.Struct,
    type: monaco.languages.SymbolKind.TypeParameter,
    module: monaco.languages.SymbolKind.Module,
    property: monaco.languages.SymbolKind.Property,
    constant: monaco.languages.SymbolKind.Constant,
    variable: monaco.languages.SymbolKind.Variable
  }
  return map[kind]
}

/** Registers DocumentSymbol (`Cmd+Shift+O`), Reference (`Shift+F12`), and Hover providers. */
export function registerExtraNavigationProviders(
  monaco: typeof Monaco,
  deps: RegisterExtraProvidersDeps
): Monaco.IDisposable[] {
  const languages = [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES]

  const docSymbolDisposable = monaco.languages.registerDocumentSymbolProvider(languages, {
    async provideDocumentSymbols(model, token) {
      if (model.getValueLength() > MAX_PARSE_BYTES) {
        return []
      }
      const grammar = resolveGrammarForFile(model.uri.path, model.getLanguageId())
      if (!grammar || token.isCancellationRequested) {
        return []
      }
      const cacheKey = documentSymbolKey(model)
      const cached = docSymbolCache.get(cacheKey)
      if (cached) {
        return cached
      }
      const items = await findAllDefinitionsInText(grammar.id, model.getValue())
      if (token.isCancellationRequested) {
        return []
      }
      const symbols = items.map((item): CachedDocumentSymbol => {
        const selectionRange: Monaco.IRange = {
          startLineNumber: item.line,
          startColumn: item.column,
          endLineNumber: item.endLine,
          endColumn: item.endColumn
        }
        // Monaco requires `range` to enclose `selectionRange`.
        const range: Monaco.IRange = {
          startLineNumber: Math.min(item.rangeStartLine, selectionRange.startLineNumber),
          startColumn:
            item.rangeStartLine < selectionRange.startLineNumber
              ? item.rangeStartColumn
              : Math.min(item.rangeStartColumn, selectionRange.startColumn),
          endLineNumber: Math.max(item.rangeEndLine, selectionRange.endLineNumber),
          endColumn:
            item.rangeEndLine > selectionRange.endLineNumber
              ? item.rangeEndColumn
              : Math.max(item.rangeEndColumn, selectionRange.endColumn)
        }
        return {
          name: item.name,
          detail: '',
          kind: toMonacoSymbolKind(monaco, item.kind),
          tags: [],
          range,
          selectionRange,
          outlineOnly: item.outlineOnly
        }
      })
      const roots = nestDocumentSymbols(symbols)
      docSymbolCache.set(cacheKey, roots)
      return roots
    }
  })

  const referenceDisposable = monaco.languages.registerReferenceProvider(languages, {
    async provideReferences(model, position, context, token) {
      if (model.getValueLength() > MAX_PARSE_BYTES) {
        return null
      }
      const word = model.getWordAtPosition(position)
      if (!word?.word) {
        return null
      }
      const ctx = deps.resolveModelNavContext(model)
      const filePath = ctx?.filePath ?? model.uri.path
      const relativePath = ctx?.relativePath ?? model.uri.path
      const languageId = model.getLanguageId()
      const grammar = resolveGrammarForFile(relativePath || filePath, languageId)
      if (!grammar) {
        return null
      }
      const sourceText = model.getValue()
      // Just after the symbol (double-click), the cursor's own column is the next token, e.g. `(`.
      const isIdent = await isIdentifierAtPosition(
        grammar.id,
        sourceText,
        position.lineNumber,
        Math.min(position.column, word.endColumn - 1)
      )
      if (!isIdent || token.isCancellationRequested) {
        return null
      }

      const controller = new AbortController()
      const cancelSub = token.onCancellationRequested(() => controller.abort())
      try {
        const hits = await resolveSymbolReferences(
          {
            worktreePath: ctx?.worktreePath ?? '',
            filePath,
            relativePath,
            languageId,
            sourceText,
            symbolName: word.word,
            includeDeclaration: context.includeDeclaration,
            signal: controller.signal
          },
          ctx?.host ?? STANDALONE_FILE_HOST
        )
        if (token.isCancellationRequested || hits.length === 0) {
          return null
        }

        const crossFilePreviewTargets: {
          filePath: string
          relativePath: string
          uri: Monaco.Uri
        }[] = []
        const locations: Monaco.languages.Location[] = hits.map((hit) => {
          const isSameFile =
            areSameFilePaths(hit.filePath, filePath, ctx?.worktreePath) ||
            areSameFilePaths(hit.relativePath, relativePath, ctx?.worktreePath)
          const targetUri =
            isSameFile || !ctx
              ? model.uri
              : buildNavigationTargetUri(
                  monaco,
                  hit.filePath,
                  ctx.worktreePath,
                  ctx.worktreeId,
                  ctx.runtimeEnvironmentId
                )
          if (!isSameFile && ctx) {
            deps.rememberCrossFileTarget(
              targetUri.toString(),
              {
                filePath: hit.filePath,
                relativePath: hit.relativePath,
                worktreeId: ctx.worktreeId,
                runtimeEnvironmentId: ctx.runtimeEnvironmentId,
                line: hit.line,
                column: hit.column,
                matchLength: Math.max(0, hit.endColumn - hit.column)
              },
              { keepExisting: true }
            )
            crossFilePreviewTargets.push({
              filePath: hit.filePath,
              relativePath: hit.relativePath,
              uri: targetUri
            })
          }
          return {
            uri: targetUri,
            range: {
              startLineNumber: hit.line,
              startColumn: hit.column,
              endLineNumber: hit.endLine,
              endColumn: hit.endColumn
            }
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
        return token.isCancellationRequested ? null : locations
      } finally {
        cancelSub.dispose()
      }
    }
  })

  return [
    docSymbolDisposable,
    referenceDisposable,
    registerNavigationHover(monaco, deps, STANDALONE_FILE_HOST)
  ]
}
