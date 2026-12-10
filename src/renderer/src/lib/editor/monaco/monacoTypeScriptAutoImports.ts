import type * as Monaco from 'monaco-editor'
import type {
  LanguageAutoImportEdit,
  LanguageNavigationQuery,
  LanguageNavigationResult
} from '../../../../../shared/language-navigation/language-navigation-contract'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'

type AutoImportQuery = (
  model: Monaco.editor.ITextModel,
  query: Pick<LanguageNavigationQuery, 'kind' | 'position' | 'completionId'>,
  signal: AbortSignal
) => Promise<LanguageNavigationResult | undefined>

export function installMonacoTypeScriptAutoImports(
  monaco: typeof Monaco,
  query: AutoImportQuery
): Monaco.IDisposable {
  const { CompletionItemKind: kind } = monaco.languages
  // LSP completion kinds use different numeric values from Monaco.
  const kinds: Record<number, Monaco.languages.CompletionItemKind> = {
    2: kind.Method,
    3: kind.Function,
    5: kind.Field,
    6: kind.Variable,
    7: kind.Class,
    8: kind.Interface,
    9: kind.Module,
    10: kind.Property,
    13: kind.Enum,
    20: kind.EnumMember,
    21: kind.Constant,
    22: kind.Struct,
    25: kind.TypeParameter
  }
  const sources = new WeakMap<
    Monaco.languages.CompletionItem,
    { model: Monaco.editor.ITextModel; version: number; completionId: string }
  >()

  async function request(
    model: Monaco.editor.ITextModel,
    input: Parameters<AutoImportQuery>[1],
    token: Monaco.CancellationToken,
    timeout: number
  ): ReturnType<AutoImportQuery> {
    if (token.isCancellationRequested || model.isDisposed()) {
      return
    }
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)])
    const subscription = token.onCancellationRequested(() => abort.abort())
    try {
      return await waitForPromiseWithSignal(query(model, input, signal), signal)
    } catch {
      return undefined
    } finally {
      subscription.dispose()
    }
  }

  function toRange({ range: { start, end } }: LanguageAutoImportEdit): Monaco.Range {
    return new monaco.Range(start.line + 1, start.character + 1, end.line + 1, end.character + 1)
  }

  return monaco.languages.registerCompletionItemProvider('typescript', {
    async provideCompletionItems(model, position, _context, token) {
      const word = model.getWordUntilPosition(position)
      if (!word.word) {
        return
      }
      const version = model.getVersionId()
      const result = await request(
        model,
        {
          kind: 'completion',
          position: { line: position.lineNumber - 1, character: position.column - 1 }
        },
        token,
        1_500
      )
      if (result?.kind !== 'completions') {
        return
      }
      const wordRange = new monaco.Range(
        position.lineNumber,
        word.startColumn,
        position.lineNumber,
        word.endColumn
      )
      const suggestions = result.items.flatMap(
        ({ id, label, source, kind: itemKind, sortText, textEdit, insertText }) => {
          const range = textEdit ? toRange(textEdit) : wordRange
          if (range.startLineNumber !== range.endLineNumber || !range.containsPosition(position)) {
            return []
          }
          const item: Monaco.languages.CompletionItem = {
            label: { label, description: source },
            kind: kinds[itemKind ?? 0] ?? kind.Variable,
            sortText,
            range,
            insertText: textEdit?.newText ?? insertText ?? label
          }
          sources.set(item, { model, version, completionId: id })
          return [item]
        }
      )
      // Resolve only against the snapshot that produced the candidate.
      return { suggestions, incomplete: true }
    },
    async resolveCompletionItem(item, token) {
      const source = sources.get(item)
      if (!source || source.model.isDisposed() || source.model.getVersionId() !== source.version) {
        return item
      }
      const result = await request(
        source.model,
        { kind: 'completionResolve', completionId: source.completionId },
        token,
        4_000
      )
      return result?.kind === 'completionEdits' && result.edits.length
        ? {
            ...item,
            additionalTextEdits: result.edits.map((edit) => ({
              range: toRange(edit),
              text: edit.newText
            }))
          }
        : item
    }
  })
}
