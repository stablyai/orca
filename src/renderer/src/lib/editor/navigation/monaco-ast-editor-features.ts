import type * as Monaco from 'monaco-editor'
import {
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText
} from './navigation-worker-client'
import { isCursorLikelyInJsxTagName } from './ast-editor-queries'
import { createTimedLruCache } from './definition-candidate-ranking'
import {
  resolveGrammarForFile,
  SUPPORTED_NAVIGATION_MONACO_LANGUAGES
} from './language-grammar-registry'
import { getNavigationModelContext } from './monaco-navigation-context'
import { getNavigationModelInstanceId } from './monaco-navigation-preview-models'
import { MAX_REFERENCES_PER_FILE } from './tree-sitter-document-queries'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

type CachedHighlights = {
  highlights: Monaco.languages.DocumentHighlight[]
  truncated: boolean
}

const documentHighlightCache = createTimedLruCache<CachedHighlights>(32, 30_000)
const JSX_TAG_WORD_PATTERN = /[\p{L}\p{N}_$.:-]+/u
const LINKED_JSX_LANGUAGES = ['typescript', 'typescriptreact', 'javascript', 'javascriptreact']

function resolveModelGrammar(model: Monaco.editor.ITextModel) {
  const navCtx = getNavigationModelContext(model.uri.toString())
  const fileHint = navCtx?.relativePath || navCtx?.filePath || model.uri.path
  return resolveGrammarForFile(fileHint, model.getLanguageId())
}

function positionInsideHighlight(
  highlights: readonly Monaco.languages.DocumentHighlight[],
  position: Monaco.IPosition
): boolean {
  return highlights.some(
    ({ range }) =>
      position.lineNumber >= range.startLineNumber &&
      position.lineNumber <= range.endLineNumber &&
      position.column >= range.startColumn &&
      position.column <= range.endColumn
  )
}

/** Registers AST-based Document Highlights (every navigation language) and Linked JSX/TSX Tag Editing. */
export function registerAstEditorFeatures(monaco: typeof Monaco): Monaco.IDisposable[] {
  const languages = [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES]

  const highlightDisposable = monaco.languages.registerDocumentHighlightProvider(languages, {
    async provideDocumentHighlights(model, position, token) {
      if (model.getValueLength() > MAX_PARSE_BYTES) {
        return null
      }
      const word = model.getWordAtPosition(position)
      if (!word?.word) {
        return null
      }
      const grammar = resolveModelGrammar(model)
      if (!grammar || token.isCancellationRequested) {
        return null
      }
      const cacheKey = `${getNavigationModelInstanceId(model)}:${model.getVersionId()}:${word.word}`
      let entry = documentHighlightCache.get(cacheKey)
      if (!entry) {
        const sites = await collectDocumentHighlightsForSymbol(
          grammar.id,
          model.getValue(),
          word.word
        )
        if (token.isCancellationRequested || sites === null) {
          return null
        }
        entry = {
          highlights: sites.map((site) => ({
            range: {
              startLineNumber: site.line,
              startColumn: site.column,
              endLineNumber: site.endLine,
              endColumn: site.endColumn
            },
            kind: site.isDeclaration
              ? monaco.languages.DocumentHighlightKind.Write
              : monaco.languages.DocumentHighlightKind.Read
          })),
          truncated: sites.length >= MAX_REFERENCES_PER_FILE
        }
        documentHighlightCache.set(cacheKey, entry)
      }

      if (entry.highlights.length === 0) {
        // Return [] (not null) so Monaco does not fall back to TextualDocumentHighlightProvider on comments/keywords.
        return []
      }
      if (positionInsideHighlight(entry.highlights, position)) {
        return entry.highlights
      }
      if (entry.truncated) {
        const activeSite = await findDocumentHighlightAtPosition(
          grammar.id,
          model.getValue(),
          position.lineNumber,
          position.column
        )
        if (token.isCancellationRequested) {
          return null
        }
        if (!activeSite) {
          return []
        }
        return [
          ...entry.highlights,
          {
            range: {
              startLineNumber: activeSite.line,
              startColumn: activeSite.column,
              endLineNumber: activeSite.endLine,
              endColumn: activeSite.endColumn
            },
            kind: activeSite.isDeclaration
              ? monaco.languages.DocumentHighlightKind.Write
              : monaco.languages.DocumentHighlightKind.Read
          }
        ]
      }
      return []
    }
  })

  const linkedJsxDisposable = monaco.languages.registerLinkedEditingRangeProvider(
    LINKED_JSX_LANGUAGES,
    {
      async provideLinkedEditingRanges(model, position, token) {
        if (model.getValueLength() > MAX_PARSE_BYTES) {
          return null
        }
        const grammar = resolveModelGrammar(model)
        if (
          !grammar ||
          (grammar.id !== 'tsx' && grammar.id !== 'javascript') ||
          token.isCancellationRequested
        ) {
          return null
        }
        // Fast O(tag length) line prefilter so 99% of cursor moves/keystrokes never copy model text or invoke WASM.
        if (
          !isCursorLikelyInJsxTagName(model.getLineContent(position.lineNumber), position.column)
        ) {
          return null
        }
        const pair = await findLinkedJsxTagRangesInText(
          grammar.id,
          model.getValue(),
          position.lineNumber,
          position.column
        )
        if (!pair || token.isCancellationRequested) {
          return null
        }
        return {
          ranges: [
            {
              startLineNumber: pair.open.line,
              startColumn: pair.open.column,
              endLineNumber: pair.open.endLine,
              endColumn: pair.open.endColumn
            },
            {
              startLineNumber: pair.close.line,
              startColumn: pair.close.column,
              endLineNumber: pair.close.endLine,
              endColumn: pair.close.endColumn
            }
          ],
          wordPattern: JSX_TAG_WORD_PATTERN
        }
      }
    }
  )

  return [
    highlightDisposable,
    linkedJsxDisposable,
    { dispose: () => documentHighlightCache.clear() }
  ]
}
