import type * as Monaco from 'monaco-editor'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { createTimedLruCache } from './definition-candidate-ranking'
import { SUPPORTED_NAVIGATION_MONACO_LANGUAGES } from './language-grammar-registry'
import { getNavigationModelInstanceId } from './monaco-navigation-preview-models'
import type { RegisterExtraProvidersDeps } from './monaco-navigation-providers'
import type { DefinitionSearchHost } from './symbol-definition-resolver'
import { formatHoverMarkdownBlocks, resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export function registerNavigationHover(
  monaco: typeof Monaco,
  deps: RegisterExtraProvidersDeps,
  standalone: DefinitionSearchHost
): Monaco.IDisposable {
  const languages = [...SUPPORTED_NAVIGATION_MONACO_LANGUAGES]
  const cache = createTimedLruCache<Monaco.languages.Hover | null>(32, 5000)
  return monaco.languages.registerHoverProvider(languages, {
    async provideHover(model, position, token) {
      if (token.isCancellationRequested || model.getValueLength() > MAX_PARSE_BYTES) {
        return null
      }
      const word = model.getWordAtPosition(position)
      if (!word?.word) {
        return null
      }
      const ctx = deps.resolveModelNavContext(model)
      const key = JSON.stringify([
        ctx?.runtimeEnvironmentId,
        ctx?.worktreeId,
        getNavigationModelInstanceId(model),
        model.getVersionId(),
        model.getLanguageId(),
        position.lineNumber,
        word.startColumn
      ])
      const cached = cache.get(key)
      if (cached !== undefined) {
        return cached
      }
      const controller = new AbortController()
      const cancelSub = token.onCancellationRequested(() => controller.abort())
      try {
        let incomplete = false
        const preview = await resolveSymbolHoverPreview(
          {
            worktreePath: ctx?.worktreePath ?? '',
            worktreeId: ctx?.worktreeId,
            runtimeEnvironmentId: ctx?.runtimeEnvironmentId,
            filePath: ctx?.filePath ?? model.uri.path,
            relativePath: ctx?.relativePath ?? model.uri.path,
            languageId: model.getLanguageId(),
            sourceText: model.getValue(),
            lineText: model.getLineContent(position.lineNumber),
            lineNumber: position.lineNumber,
            // Just after the symbol (double-click or right-edge hover), the cursor's own column is the next token, e.g. `(`.
            column: Math.min(position.column, word.endColumn - 1),
            symbolName: word.word,
            modelInstanceId: getNavigationModelInstanceId(model),
            contentVersion: model.getVersionId(),
            onIncomplete: () => {
              incomplete = true
            },
            signal: controller.signal
          },
          ctx?.host ?? standalone,
          detectLanguage,
          ctx?.readCache
        )
        if (token.isCancellationRequested) {
          return null
        }

        if (!preview) {
          if (!incomplete) {
            cache.set(key, null)
          }
          return null
        }
        const contents: Monaco.IMarkdownString[] = formatHoverMarkdownBlocks(preview).map(
          (value) => ({ value })
        )

        const hover = {
          range: {
            startLineNumber: position.lineNumber,
            startColumn: word.startColumn,
            endLineNumber: position.lineNumber,
            endColumn: word.endColumn
          },
          contents
        }
        if (!incomplete) {
          cache.set(key, hover)
        }
        return hover
      } finally {
        cancelSub.dispose()
      }
    }
  })
}
